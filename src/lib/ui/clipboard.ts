/**
 * Portapapeles del borrador (REG-51, mockup 05). Copia manual, nunca envío.
 * Devuelve false si el navegador lo bloquea: el UI muestra el fallback manual.
 */

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Texto completo que se copia: el cuerpo ya lleva el prefijo de no envío. */
export function draftClipboardText(body: string): string {
  return body;
}

/**
 * Selección manual del área del borrador (fallback 05·d): elige el contenido
 * del elemento para que Ctrl+C / ⌘C copie exactamente el texto.
 */
export function selectElementText(element: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
}
