# `@memberjunction/ai-control-security-core`

Framework-agnostic L0 control security runtime (`mjUILayer: "runtime"`) shared by MemberJunction Browser Extension (`@memberjunction/browser-extension-core`) and Native Desktop OS Control (`@memberjunction/desktop-app`).

## Capabilities

- **5-Tier `SupportPermissionLadder`**: `Disabled` < `SeeOnly` < `CoBrowseHighlight` < `ActWithApproval` < `ActSupervised` with deterministic verb classification and non-overridable enterprise ceiling clamping.
- **Enterprise MDM `ControlPolicyCascade`**: Server URL allowlists/locks, perception exposure ceilings, desktop control disablement (`AllowDesktopControl`), and lease duration upper bounds (`MaxDesktopLeaseDurationMs`).
- **Time-Boxed `ControlLeaseManager`**: Default-off explicit opt-in consent lifecycle (default 5 min, max 30 min), pause/resume, expiry auto-termination, and instant kill-switch revocation. A lease request that nobody answers ends after 2 minutes (`CONTROL_LEASE_REQUEST_TTL_MS`).
- **Zero-Trust `SensitiveTargetGuard`**: Protects browser password vaults/banking domains, OS password managers (1Password, Bitwarden, Keychain Access, KeePass), macOS `SecurityAgent`, Windows UAC/Credential UI, Linux polkit/keyrings, secure desktops, and password/OTP/`AXSecureTextField` inputs.
- **Immutable Redacted Audit Builder**: `CreateSanitizedControlAuditEntry` guarantees raw typed text, secrets, and sensitive window titles are never recorded in audit logs.
