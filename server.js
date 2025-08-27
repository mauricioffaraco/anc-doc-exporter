const express = require('express');
const { google } = require('googleapis');
const { Readable } = require('stream');

const app = express();
app.use(express.json());

// Health check (Render uses this)
app.get('/health', (req, res) => res.send('ok'));

function auth() {
  const o = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );
  o.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  return o;
}

function streamToBuffer(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', c => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

app.post('/export', async (req, res) => {
  try {
    const { title = 'Untitled', author = 'Unknown', manuscript_markdown = '' } = req.body;

    const authClient = auth();
    const drive = google.drive({ version: 'v3', auth: authClient });
    const docs  = google.docs({  version: 'v1', auth: authClient });

    // 1) Create Doc
    const created = await docs.documents.create({ requestBody: { title } });
    const docId = created.data.documentId;

    // 2) Write basic content
    const text = `# ${title}\nAuthor: ${author}\n\n${manuscript_markdown}`;
    await docs.documents.batchUpdate({
      documentId: docId,
      requestBody: { requests: [{ insertText: { location: { index: 1 }, text } }] }
    });

    // 3) Move to folder (optional)
    if (process.env.GOOGLE_FOLDER_ID) {
      await drive.files.update({ fileId: docId, addParents: process.env.GOOGLE_FOLDER_ID });
    }

    // 4) Make Doc readable by anyone (public read)
    await drive.permissions.create({
      fileId: docId,
      requestBody: { role: 'reader', type: 'anyone' }
    });
    const doc_url = `https://docs.google.com/document/d/${docId}/edit`;

    // 5) Export PDF
    const pdfStream = await drive.files.export(
      { fileId: docId, mimeType: 'application/pdf' },
      { responseType: 'stream' }
    );
    const pdfBuf = await streamToBuffer(pdfStream.data);
    const pdf = await drive.files.create({
      requestBody: {
        name: `${title}.pdf`,
        mimeType: 'application/pdf',
        parents: process.env.GOOGLE_FOLDER_ID ? [process.env.GOOGLE_FOLDER_ID] : []
      },
      media: { mimeType: 'application/pdf', body: Readable.from(pdfBuf) }
    });
    await drive.permissions.create({
      fileId: pdf.data.id,
      requestBody: { role: 'reader', type: 'anyone' }
    });
    const pdf_url = `https://drive.google.com/file/d/${pdf.data.id}/view`;

    // 6) Export DOCX
    const docxStream = await drive.files.export(
      { fileId: docId, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      { responseType: 'stream' }
    );
    const docxBuf = await streamToBuffer(docxStream.data);
    const docx = await drive.files.create({
      requestBody: {
        name: `${title}.docx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        parents: process.env.GOOGLE_FOLDER_ID ? [process.env.GOOGLE_FOLDER_ID] : []
      },
      media: {
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        body: Readable.from(docxBuf)
      }
    });
    await drive.permissions.create({
      fileId: docx.data.id,
      requestBody: { role: 'reader', type: 'anyone' }
    });
    const docx_url = `https://drive.google.com/file/d/${docx.data.id}/view`;

    res.json({ ok: true, doc_url, pdf_url, docx_url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: String(e) });
  }
});

app.listen(process.env.PORT || 3000, () =>
  console.log('running on :' + (process.env.PORT || 3000))
);
