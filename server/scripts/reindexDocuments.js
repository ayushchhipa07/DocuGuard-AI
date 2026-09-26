const argumentsList = process.argv.slice(2);
const documentIds = [];
let baseUrl = process.env.DOCUGUARD_API_URL || 'http://localhost:3000';

for (let index = 0; index < argumentsList.length; index += 1) {
  if (argumentsList[index] === '--document-id' && argumentsList[index + 1]) {
    documentIds.push(argumentsList[index + 1]);
    index += 1;
  } else if (argumentsList[index] === '--url' && argumentsList[index + 1]) {
    baseUrl = argumentsList[index + 1];
    index += 1;
  }
}

const response = await fetch(`${baseUrl.replace(/\/$/u, '')}/api/documents/reindex`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(documentIds.length ? { documentIds } : {}),
});
const result = await response.json();

if (!response.ok) {
  throw new Error(result.message || 'Document reindex failed');
}

process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
