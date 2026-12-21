package main

import (
	"bufio"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
)

type execRequest struct {
	Command string            `json:"command"`
	Args    []string          `json:"args"`
	Env     map[string]string `json:"env"`
	Cwd     string            `json:"cwd"`
	Stdin   string            `json:"stdin,omitempty"`
}

type execFrame struct {
	Type string  `json:"type"`
	Data *string `json:"data,omitempty"`
	Code *int    `json:"code,omitempty"`
}

func strPtr(s string) *string {
	return &s
}

const workspaceRoot = "/workspace"

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "80"
	}
	if err := os.MkdirAll(workspaceRoot, 0o755); err != nil {
		log.Fatalf("failed to ensure workspace root %s: %v", workspaceRoot, err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", handleHealthz)
	mux.HandleFunc("/v1/exec", handleExec)
	mux.HandleFunc("/v1/files", handleFiles)

	log.Printf("mj-exec-daemon listening on :%s", port)
	if err := http.ListenAndServe(":"+port, mux); err != nil {
		log.Fatalf("server exited: %v", err)
	}
}

func handleHealthz(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok\n"))
}

func handleExec(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req execRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(req.Command) == "" {
		http.Error(w, "command is required", http.StatusBadRequest)
		return
	}

	cmd := exec.CommandContext(r.Context(), req.Command, req.Args...)
	if req.Cwd != "" {
		cmd.Dir = req.Cwd
	} else {
		cmd.Dir = workspaceRoot
	}

	// Build minimal environment plus request-provided placeholder variables (never host secrets).
	// Preserve safe TLS trust-bundle paths injected by Substrate systemInfo volumes so curl/node/python
	// trust atenet-egress per-SNI MITM leaf certificates for allowlisted HTTPS egress.
	env := []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=" + workspaceRoot,
		"TERM=xterm-256color",
	}
	for _, caVar := range []string{"SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE"} {
		if val := os.Getenv(caVar); val != "" {
			env = append(env, caVar+"="+val)
		}
	}
	for k, v := range req.Env {
		env = append(env, k+"="+v)
	}
	cmd.Env = env
	if req.Stdin != "" {
		cmd.Stdin = strings.NewReader(req.Stdin)
	}

	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		http.Error(w, "stdout pipe error: "+err.Error(), http.StatusInternalServerError)
		return
	}
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		http.Error(w, "stderr pipe error: "+err.Error(), http.StatusInternalServerError)
		return
	}

	if err := cmd.Start(); err != nil {
		http.Error(w, "failed to start command: "+err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/x-ndjson")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)

	var writeMu sync.Mutex
	writeFrame := func(frame execFrame) {
		writeMu.Lock()
		defer writeMu.Unlock()
		b, err := json.Marshal(frame)
		if err != nil {
			return
		}
		_, _ = w.Write(append(b, '\n'))
		if flusher != nil {
			flusher.Flush()
		}
	}

	var streamErrMu sync.Mutex
	var streamErr error
	var wg sync.WaitGroup
	streamLines := func(streamName string, reader io.Reader) {
		defer wg.Done()
		scanner := bufio.NewScanner(reader)
		scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for scanner.Scan() {
			writeFrame(execFrame{Type: streamName, Data: strPtr(scanner.Text())})
		}
		if err := scanner.Err(); err != nil {
			// Drain remaining pipe data so the child process does not deadlock on a full pipe.
			_, _ = io.Copy(io.Discard, reader)
			streamErrMu.Lock()
			if streamErr == nil {
				streamErr = err
			}
			streamErrMu.Unlock()
			writeFrame(execFrame{Type: "error", Data: strPtr(streamName + " stream error: " + err.Error())})
		}
	}

	wg.Add(2)
	go streamLines("stdout", stdoutPipe)
	go streamLines("stderr", stderrPipe)
	wg.Wait()

	exitCode := 0
	if err := cmd.Wait(); err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = 1
			writeFrame(execFrame{Type: "error", Data: strPtr(err.Error())})
		}
	}
	if streamErr != nil && exitCode == 0 {
		exitCode = 1
	}
	writeFrame(execFrame{Type: "exit", Code: &exitCode})
}

func handleFiles(w http.ResponseWriter, r *http.Request) {
	relPath := strings.TrimPrefix(filepath.Clean("/"+r.URL.Query().Get("path")), "/")
	if relPath == "" || relPath == "." {
		http.Error(w, "path query parameter is required", http.StatusBadRequest)
		return
	}
	fullPath := filepath.Join(workspaceRoot, relPath)
	if !strings.HasPrefix(fullPath, workspaceRoot+string(os.PathSeparator)) {
		http.Error(w, "path escapes workspace", http.StatusForbidden)
		return
	}

	switch r.Method {
	case http.MethodPut:
		if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		f, err := os.Create(fullPath)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		defer f.Close()
		if _, err := io.Copy(f, r.Body); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusCreated)
	case http.MethodGet:
		http.ServeFile(w, r, fullPath)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}
