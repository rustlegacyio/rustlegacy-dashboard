// Throwaway values for the e2e run only. Nothing here is a real secret: the server is started on a
// temporary data directory and thrown away afterwards.
export const E2E_PORT = Number(process.env.E2E_PORT || 3100);
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;
export const E2E_INGEST_TOKEN = 'e2e-ingest-token-jetable';
