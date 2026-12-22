// v216 : association d'un fichier JSON importé et sauvegarde. Quand le
// navigateur fournit l'API File System Access (Chromium), le handle conservé
// permet d'écraser le fichier d'origine ; sinon (Firefox, Safari) le même nom
// est proposé au téléchargement, l'utilisateur confirmant le remplacement.

export function canPickWritableJson() {
  return typeof window !== 'undefined'
    && typeof window.showOpenFilePicker === 'function';
}

export async function pickJsonFile() {
  if (!canPickWritableJson()) return null;
  const [handle] = await window.showOpenFilePicker({
    multiple: false,
    types: [{
      description: 'Score Bigram JSON',
      accept: { 'application/json': ['.json'] }
    }]
  });
  return handle ?? null;
}

export async function writeJsonToHandle(handle, text) {
  const writable = await handle.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (error) {
    await writable.abort?.();
    throw error;
  }
}

export function downloadJson(text, filename, doc = document) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = doc.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// Écrit dans le handle associé ; si l'écriture directe échoue (permission
// retirée, fichier déplacé, navigateur sans API), repli sur le téléchargement
// sous le même nom pour ne jamais perdre les modifications.
export async function saveJson({ handle = null, filename, text, download = downloadJson }) {
  if (!filename) return { mode: 'none' };
  if (handle) {
    try {
      await writeJsonToHandle(handle, text);
      return { mode: 'handle', filename };
    } catch (error) {
      download(text, filename);
      return { mode: 'fallback', filename, error };
    }
  }
  download(text, filename);
  return { mode: 'download', filename };
}
