'use strict';

const { PDFDocument } = require('pdf-lib');

/**
 * Cuenta la cantidad de páginas de un buffer PDF sin mutarlo.
 * @param {Buffer|Uint8Array} pdfBuffer
 * @returns {Promise<number>}
 */
async function contarPaginasPdf(pdfBuffer) {
    if (!pdfBuffer || (!Buffer.isBuffer(pdfBuffer) && !(pdfBuffer instanceof Uint8Array)) || pdfBuffer.length === 0) {
        return 0;
    }
    const doc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
    return doc.getPageCount();
}

/**
 * Unifica múltiples buffers PDF en un único documento PDF multipágina usando pdf-lib,
 * preservando el orden estricto de entrada (Hoja 1+ = primer documento).
 * Si recibe 1 solo buffer válido, lo devuelve sin recompresión innecesaria.
 *
 * @param {Array<Buffer|Uint8Array>} buffers
 * @returns {Promise<{ buffer: Buffer, totalPages: number, merged: boolean, partsCount: number }>}
 */
async function unirPdfsBuffers(buffers = []) {
    const validos = (Array.isArray(buffers) ? buffers : []).filter(
        b => b && (Buffer.isBuffer(b) || b instanceof Uint8Array) && b.length > 0
    );

    if (validos.length === 0) {
        throw new Error('No hay documentos PDF válidos para unificar.');
    }

    if (validos.length === 1) {
        const singleBuf = Buffer.isBuffer(validos[0]) ? validos[0] : Buffer.from(validos[0]);
        const totalPages = await contarPaginasPdf(singleBuf);
        return {
            buffer: singleBuf,
            totalPages,
            merged: false,
            partsCount: 1
        };
    }

    const mergedPdf = await PDFDocument.create();
    for (const rawBuf of validos) {
        const srcDoc = await PDFDocument.load(rawBuf, { ignoreEncryption: true });
        const pageIndices = srcDoc.getPageIndices();
        const copiedPages = await mergedPdf.copyPages(srcDoc, pageIndices);
        for (const page of copiedPages) {
            mergedPdf.addPage(page);
        }
    }

    const bytes = await mergedPdf.save();
    return {
        buffer: Buffer.from(bytes),
        totalPages: mergedPdf.getPageCount(),
        merged: true,
        partsCount: validos.length
    };
}

module.exports = {
    contarPaginasPdf,
    unirPdfsBuffers
};
