package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleExecDeliversOversizedStdinIntact(t *testing.T) {
	oversizedPrompt := strings.Repeat("PROMPT_SEGMENT_0123456789ABCDEF_", 8192) + "END_MARKER"
	bodyBytes, err := json.Marshal(execRequest{
		Command: "cat",
		Args:    []string{},
		Cwd:     t.TempDir(),
		Stdin:   oversizedPrompt,
	})
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/v1/exec", bytes.NewReader(bodyBytes))
	rec := httptest.NewRecorder()
	handleExec(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var stdoutBuilder strings.Builder
	var exitCode *int
	scanner := bufio.NewScanner(rec.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		var frame execFrame
		if err := json.Unmarshal(scanner.Bytes(), &frame); err != nil {
			t.Fatalf("unmarshal frame: %v", err)
		}
		switch frame.Type {
		case "stdout":
			stdoutBuilder.WriteString(frame.Data)
		case "exit":
			exitCode = frame.Code
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatalf("scan response: %v", err)
	}
	if exitCode == nil || *exitCode != 0 {
		t.Fatalf("expected exit code 0, got %v", exitCode)
	}
	if stdoutBuilder.String() != oversizedPrompt {
		t.Fatalf("stdin mismatch: expected %d bytes, got %d bytes", len(oversizedPrompt), stdoutBuilder.Len())
	}
}

func TestHandleExecReportsScannerErrorOnOversizedLine(t *testing.T) {
	bodyBytes, err := json.Marshal(execRequest{
		Command: "python3",
		Args:    []string{"-c", "import sys; sys.stdout.write(chr(120) * (5 * 1024 * 1024) + chr(10))"},
		Cwd:     t.TempDir(),
	})
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/v1/exec", bytes.NewReader(bodyBytes))
	rec := httptest.NewRecorder()
	handleExec(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d", rec.Code)
	}

	var sawError bool
	var exitCode *int
	scanner := bufio.NewScanner(rec.Body)
	for scanner.Scan() {
		var frame execFrame
		if err := json.Unmarshal(scanner.Bytes(), &frame); err != nil {
			t.Fatalf("unmarshal frame: %v", err)
		}
		if frame.Type == "error" {
			sawError = true
		}
		if frame.Type == "exit" {
			exitCode = frame.Code
		}
	}
	if !sawError {
		t.Fatalf("expected error frame when output line exceeds 4 MiB scanner buffer")
	}
	if exitCode == nil || *exitCode == 0 {
		t.Fatalf("expected non-zero exit code on stream error, got %v", exitCode)
	}
}
