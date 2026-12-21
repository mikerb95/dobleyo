// Reduce la foto en el celular antes de enviarla.
//
// Claude no aprovecha más de ~1.568 px por lado: una foto de 12 MP mandada
// entera cuesta los mismos tokens que una reducida, pero tarda más en subir
// y puede pasarse del límite de 4,5 MB de Vercel. Se envía como JPEG.

export const LADO_MAXIMO = 1568;
const CALIDAD = 0.85;

/** Medidas finales conservando la proporción. Pura, para pruebas. */
export function medidasReducidas(ancho, alto, max = LADO_MAXIMO) {
  const lado = Math.max(ancho, alto);
  if (!lado || lado <= max) return { ancho, alto };
  const f = max / lado;
  return { ancho: Math.round(ancho * f), alto: Math.round(alto * f) };
}

async function decodificar(archivo) {
  if ("createImageBitmap" in window) {
    try {
      return await createImageBitmap(archivo, { imageOrientation: "from-image" });
    } catch {
      /* algunos formatos (HEIC en Chrome) no se decodifican así */
    }
  }
  const url = URL.createObjectURL(archivo);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Devuelve un Blob JPEG reducido, o lanza un Error con un mensaje para la persona. */
export async function reducirFoto(archivo) {
  let fuente;
  try {
    fuente = await decodificar(archivo);
  } catch {
    throw new Error("No se pudo abrir esa imagen. Tome la foto con la cámara de la app o use JPG o PNG.");
  }
  const { ancho, alto } = medidasReducidas(fuente.width, fuente.height);
  const lienzo = document.createElement("canvas");
  lienzo.width = ancho;
  lienzo.height = alto;
  const ctx = lienzo.getContext("2d");
  ctx.drawImage(fuente, 0, 0, ancho, alto);
  fuente.close?.();
  const blob = await new Promise((ok) => lienzo.toBlob(ok, "image/jpeg", CALIDAD));
  if (!blob) throw new Error("No se pudo preparar la foto. Intente de nuevo.");
  return blob;
}
