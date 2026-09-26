import { PDFParse } from 'pdf-parse';

export function hasPdfSignature(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length > 0 &&
    buffer.subarray(0, 1_024).toString('latin1').includes('%PDF-')
  );
}

export async function parsePdf(buffer) {
  if (!hasPdfSignature(buffer)) {
    throw new Error('Invalid PDF signature');
  }

  let parser;

  try {
    parser = new PDFParse({
      data: Uint8Array.from(buffer),
      stopAtErrors: true,
    });

    const result = await parser.getText();

    return {
      pageCount: result.total,
      sections: result.pages.map((page) => ({
        text: page.text,
        page: page.num,
      })),
    };
  } finally {
    if (parser) {
      await parser.destroy().catch(() => undefined);
    }
  }
}
