// Loads apps/api/.env before any other module reads process.env.
try {
  process.loadEnvFile();
} catch {
  // no .env file: rely on the real environment (production)
}
