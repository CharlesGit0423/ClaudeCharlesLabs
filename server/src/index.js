import express from 'express';
import cors from 'cors';
import accountTypesRouter from './routes/accountTypes.js';
import clientsRouter from './routes/clients.js';
import templatesRouter from './routes/templates.js';
import documentsRouter from './routes/documents.js';
import auditRouter from './routes/audit.js';
import { UPLOAD_DIR } from './services/uploadConfig.js';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

// Demo-only: no auth layer sits in front of this yet (see README limitations).
// A production deployment must gate this behind the same RBAC as the API.
app.use('/uploads', express.static(UPLOAD_DIR));

app.use('/api/account-types', accountTypesRouter);
app.use('/api/clients', clientsRouter);
app.use('/api/templates', templatesRouter);
app.use('/api/documents', documentsRouter);
app.use('/api/audit-log', auditRouter);

// Multer / validation errors surface as JSON instead of an HTML stack trace.
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`DCO-DVP API listening on http://localhost:${PORT}`);
});
