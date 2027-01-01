# Auth Provider Verified-Email Claim Setup

MemberJunction's `userHandling.requireVerifiedEmail` setting requires external OIDC/OAuth identity tokens to assert that the user's email address has been verified by the identity provider (`email_verified === true` or Microsoft Entra ID `xms_edov === true`).

- **New installs (6.3+):** `mj install` and `distribution.config.cjs` enable `userHandling: { requireVerifiedEmail: true }` by default.
- **Upgrading existing 6.x deployments:** `requireVerifiedEmail` defaults to `false` in 6.3 for backwards compatibility (with a startup warning) and will flip to `true` in MJ v7.
- **Fail-closed on explicit `false`:** An explicit `email_verified: false` or `xms_edov: false` claim is **always** rejected regardless of `verifiedEmailOptionalProviders`.

---

## Provider-by-Provider Setup

### Microsoft Entra ID (Azure AD)

Microsoft Entra ID **does not** emit the standard OIDC `email_verified` claim by default. Instead, Entra emits the `xms_edov` (Email Domain Owner Verified) optional claim — **and only when the `email` optional claim is also configured on the app registration**.

1. Open **Microsoft Entra admin center** → **App registrations** → select your MJ application.
2. Go to **Token configuration** → **Add optional claim**.
3. Select **ID** (and **Access** if your API validates access tokens) and add **both**:
   - `email`
   - `xms_edov`
4. Ensure users who sign in have a verified `mail` / email attribute (member users without a mailbox may omit `email`).

> [!WARNING]
> **Why MJ does not automatically exempt Entra tenants:** Even in a single-tenant Entra directory, B2B guest accounts can carry unverified external `email` claims when `xms_edov` is absent. Under `requireVerifiedEmail: true`, Entra tokens without `xms_edov: true` fail closed.

If you cannot enable `email` + `xms_edov` before first admin sign-in, exempt **only your exact tenant issuer URL** — **never** the broad provider name `'azure'`:

```js
// mj.config.cjs
module.exports = {
  userHandling: {
    requireVerifiedEmail: true,
    verifiedEmailOptionalProviders: [
      'https://login.microsoftonline.com/<your-tenant-id>/v2.0',
    ],
  },
};
```

### Auth0

- Auth0 includes `email_verified` in ID tokens when the `email` scope is requested.
- Ensure your Auth0 application requests `openid profile email`, and disable sign-in for unverified database connections (or enforce email verification in a Post-Login Action).

### Amazon Cognito

- Cognito includes `email_verified` in ID tokens when the `email` scope is requested and the user's email attribute is verified.
- Enable **Auto-verified attributes → email** in the User Pool configuration.

### Okta

- Okta includes `email_verified` in standard OIDC ID tokens when the `email` scope is requested.
- Verify your Authorization Server's `email` claim is not overridden to omit `email_verified`.

### Google Workspace

- Google OIDC ID tokens include `email_verified: true` for verified Google accounts when the `email` scope is requested.

### WorkOS

- WorkOS AuthKit / SSO OIDC tokens include `email_verified` when the `email` scope is configured on the connection.
