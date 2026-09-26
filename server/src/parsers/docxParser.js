import mammoth from 'mammoth';

export function hasZipSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return false;
  }

  const signature = buffer.subarray(0, 4).toString('hex');
  return ['504b0304', '504b0506', '504b0708'].includes(signature);
}

export async function parseDocx(buffer) {
  if (!hasZipSignature(buffer)) {
    throw new Error('Invalid DOCX container signature');
  }

  const result = await mammoth.extractRawText({ buffer });

  return {
    pageCount: null,
    sections: [
      {
        text: result.value,
        page: null,
      },
    ],
  };
}
