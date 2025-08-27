const express = require('express');
const { google } = require('googleapis');
const { Readable } = require('stream');

const app = express();
app.use(express.json());

// Health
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

/**
 * POST /export
 * body: { title, author, manuscript_markdown, documentId?, finalize? }
 * - sem documentId: cria Doc novo
 * - com documentId: anexa conteúdo no fim do Doc
 * - finalize=true: exporta PDF/DOCX e devolve urls
 */
app.post('/export', async (req, res) => {
  try {
    const {
      title = 'Untitled',
      author = 'Unknown',
      manuscript_markdown = '',
      documentId,
      finalize = false
    } = req.body;

    const authClient = auth();
    const drive = google.drive({ version: 'v3', auth: authClient });
    const docs  = google.docs({  version: 'v1', auth: authClient });

    // 1) cria ou usa Doc existente
    let docId = documentId;
    if (!docId) {
      const created = await docs.documents.create({ requestBody: { title } });
      docId = created.data.documentId;

      // cabeçalho inicial só na criação
      const header = `# ${title}\nAuthor: ${author}\n\n`;
      await docs.documents.batchUpdate({
        documentId: docId,
        requestBody: { requests: [{ insertText: { location: { index: 1 }, text: header } }] }
      });

      // permissão leitura pública
      await drive.permissions.create({
        fileId: docId,
        requestBody: { role: 'reader', type: 'anyone' }
      });
    }

    // 2) anexa texto no fim do Doc (se houver)
    if (manuscript_markdown && manuscript_markdown.length > 0) {
      // pega o tamanho atual para saber o index de inserção no fim
      const meta = await docs.documents.get({ documentId: docId });
      const endIndex = meta.data.body.content[meta.data.body.content.length - 1].endIndex || 1;

      await docs.documents.batchUpdate({
        documentId: docId,
        requestBody: {
          requests: [{ insertText: { location: { index: endIndex - 1 }, text: manuscript_markdown + '\n' } }]
        }
      });
    }

    const doc_url = `https://docs.google.com/document/d/${docId}/edit`;

    // 3) se não for finalizar, retorna só o básico
    if (!finalize) {
      return res.json({ ok: true, documentId: docId, doc_url });
    }

    // 4) exporta PDF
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

    // 5) exporta DOCX
    const docxStream = await drive.files.export(
      { fileId: docId, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      { responseType: 'stream' }
    );
    const docxBuf = await streamToBuffer(docxStream.data);
    const docx = await drive.files.create({
      requestBody: {
        name: `${title}.docx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document`,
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

    res.json({ ok: true, documentId: docId, doc_url, pdf_url, docx_url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: String(e) });
  }
});

app.listen(process.env.PORT || 3000, () =>
  console.log('running on :' + (process.env.PORT || 3000))
);
