/**
 * License admin CLI.
 *
 *   npm run license -- create [email]   Issue a Pro license key
 *   npm run license -- list             List all licenses
 *   npm run license -- revoke <KEY>     Revoke a license
 *
 * Writes to the same data/db.json the server uses (set DATA_DIR to point
 * elsewhere). Restart the server after editing if it is running, or use the
 * Stripe flow which updates the store live.
 */
import { createLicense, flush, getLicense, listLicenses, revokeLicense } from "../server/store";

const [cmd, arg] = process.argv.slice(2);

switch (cmd) {
  case "create": {
    const lic = createLicense({ plan: "pro", email: arg || null, source: "manual" });
    flush();
    console.log(lic.key);
    break;
  }
  case "list": {
    const rows = listLicenses();
    if (!rows.length) console.log("No licenses yet.");
    for (const l of rows) {
      console.log(`${l.key}  ${l.status.padEnd(7)}  ${l.source.padEnd(6)}  ${l.createdAt.slice(0, 10)}  ${l.email ?? ""}`);
    }
    break;
  }
  case "revoke": {
    const lic = getLicense(arg);
    if (!lic) {
      console.error("License not found.");
      process.exit(1);
    }
    revokeLicense(lic.key);
    flush();
    console.log(`Revoked ${lic.key}`);
    break;
  }
  default:
    console.log("Usage: npm run license -- <create [email] | list | revoke KEY>");
    process.exit(cmd ? 1 : 0);
}
