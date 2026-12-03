/** Saves base64 data as a file through the browser's download. */
export function DownloadBase64File(fileName: string, base64: string, mimeType = 'application/zip'): void {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    // The download starts from the click; the URL is released after the current task.
    setTimeout(() => URL.revokeObjectURL(url));
}
