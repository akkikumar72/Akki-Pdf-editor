export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // Defer revocation: revoking synchronously in the same tick can abort the
  // download of a large blob in some browsers before they finish reading it.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

export function dataUrlToBytes(dataUrl: string) {
  const [header = "", base64 = ""] = dataUrl.split(",");
  if (!/^data:/i.test(header) || !base64) {
    throw new Error("Malformed data URL: expected a base64 data: payload.");
  }
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error("Malformed data URL: invalid base64 payload.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function safeBaseName(filename: string) {
  return filename.replace(/\.[^.]+$/, "").replace(/[^a-z0-9-_]+/gi, "-").replace(/^-|-$/g, "") || "document";
}
