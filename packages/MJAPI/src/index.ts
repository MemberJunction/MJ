/**
 * MemberJunction API Server (MJ 3.0 Minimal Architecture)
 * All initialization logic is in @memberjunction/server-bootstrap
 */
import { createMJServer } from '@memberjunction/server-bootstrap';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

// Import generated packages to trigger class registration
import 'mj_generatedentities';
import 'mj_generatedactions';

// Import pre-built MJ class registrations manifest (covers all @memberjunction/* packages)
import '@memberjunction/server-bootstrap/mj-class-registrations';

// Import supplemental manifest for user-defined classes (generated at prestart with --exclude-packages @memberjunction)
import './generated/class-registrations-manifest.js';

// Optional: Import communication providers if needed
// import '@memberjunction/communication-sendgrid';
// import '@memberjunction/communication-teams';

// Optional: Import custom auth/user creation logic
// See: /docs/examples/custom-user-creation/README.md
// import './custom/customUserCreation';

// Import telephony adapters to register server extensions and resolvers
import { RESOLVER_PATHS as TELEPHONY_RESOLVER_PATHS, LoadTelephonyAdapters } from '@memberjunction/telephony-adapters';
LoadTelephonyAdapters();

// Resolve resolver paths relative to this file
const __dirname = fileURLToPath(new URL('.', import.meta.url));
const resolverPaths = [
  resolve(__dirname, 'generated/generated.{js,ts}'),
  ...TELEPHONY_RESOLVER_PATHS,
];

// Start the server
createMJServer({ resolverPaths }).catch((error) => {
  console.error(error);
  process.exit(1);
});