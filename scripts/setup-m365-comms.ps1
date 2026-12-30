<#
.SYNOPSIS
    Idempotently provisions Microsoft 365 Entra ID applications and Exchange Online
    Application RBAC for MemberJunction notifications and delegated user mail/calendar access.

.DESCRIPTION
    Creates or reconciles:
      1. Notifications App Registration (app-only, zero Entra Mail.Send app permission).
      2. Delegated User OAuth App Registration (delegated Mail.ReadWrite, Mail.Send,
         Calendars.ReadWrite, offline_access, openid, profile, email).
      3. Shared Notifications Mailbox (verified RecipientTypeDetails -eq 'SharedMailbox')
         with interactive Entra sign-in disabled via immutable ExternalDirectoryObjectId.
      4. Exchange Online Service Principal, exact single-mailbox ManagementScope, and
         ManagementRoleAssignment granting 'Application Mail.Send' scoped ONLY to that mailbox.
      5. Mandatory fail-closed verification:
         - Terminating -All Entra AppRoleAssignment & RequiredResourceAccess audit (zero Graph Mail.*).
         - Exact ManagementScope filter and ManagementRoleAssignment principal/role/scope checks.
         - Audit of ALL Exchange RBAC assignments on the notifications principal (no broader mail roles).
         - Conclusive POSITIVE Test-ServicePrincipalAuthorization against the notifications mailbox.
         - Conclusive NEGATIVE Test-ServicePrincipalAuthorization against a canary user mailbox.

    Never writes secrets to disk and never emits plaintext secrets to stdout/pipeline output.
    Optional secret generation stores credentials directly in Azure Key Vault (-KeyVaultName)
    and is idempotent across reruns unless -RotateSecrets is explicitly specified.

.PARAMETER TenantId
    Microsoft Entra Tenant GUID.

.PARAMETER NotificationsMailbox
    Primary SMTP address of the shared mailbox (e.g., notifications@example.com).

.PARAMETER CanaryUserMailbox
    Primary SMTP address of a real user mailbox that MUST remain denied (e.g., alex@example.com).

.PARAMETER NotificationsAppName
    Display name for the Notifications Entra application (default: MemberJunction Notifications).

.PARAMETER UserOAuthAppName
    Display name for the Delegated User OAuth Entra application (default: MemberJunction Delegated Mail).

.PARAMETER NotificationsAppId
    Optional existing AppId to target deterministically instead of looking up by DisplayName.

.PARAMETER UserOAuthAppId
    Optional existing AppId to target deterministically instead of looking up by DisplayName.

.PARAMETER RedirectUris
    OAuth redirect URIs for the Delegated User OAuth app.

.PARAMETER ScopeName
    Exchange Online ManagementScope name (default: MJ Notifications Mailbox Scope).

.PARAMETER RoleAssignmentName
    Exchange Online ManagementRoleAssignment name (default: MJ Notifications Mail Send Assignment).

.PARAMETER CreateClientSecrets
    When specified, ensures named client secrets exist and stores them directly into -KeyVaultName
    (never printed or returned in stdout).

.PARAMETER KeyVaultName
    Required when -CreateClientSecrets is specified. Target Azure Key Vault name receiving secrets.

.PARAMETER RotateSecrets
    When specified with -CreateClientSecrets, rotates existing managed secrets instead of reusing them.

.PARAMETER SkipVerification
    Skip the Test-ServicePrincipalAuthorization assertions (NOT recommended; use only when Exchange
    RBAC propagation is still pending and re-run without -SkipVerification once propagated).
#>

[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')]
    [string]$TenantId,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[^@\s]+@[^@\s]+\.[^@\s]+$')]
    [string]$NotificationsMailbox,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[^@\s]+@[^@\s]+\.[^@\s]+$')]
    [string]$CanaryUserMailbox,

    [string]$NotificationsAppName = 'MemberJunction Notifications',
    [string]$UserOAuthAppName = 'MemberJunction Delegated Mail',
    [string]$NotificationsAppId = '',
    [string]$UserOAuthAppId = '',
    [string[]]$RedirectUris = @('http://localhost:4000/oauth/callback'),
    [string]$ScopeName = 'MJ Notifications Mailbox Scope',
    [string]$RoleAssignmentName = 'MJ Notifications Mail Send Assignment',
    [switch]$CreateClientSecrets,
    [string]$KeyVaultName = '',
    [switch]$RotateSecrets,
    [switch]$SkipVerification
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Well-known Microsoft Graph Resource App ID and permission GUIDs
$GraphResourceAppId = '00000003-0000-0000-c000-000000000000'
# Forbidden Graph Application permissions on Notifications app (organization-wide access):
$ForbiddenGraphAppRoles = @{
    'b633e1c5-b582-4048-a93e-9f11b44c7e96' = 'Mail.Send (Application)'
    'e2a3a72e-5f79-4c64-b1b1-878b674786c9' = 'Mail.ReadWrite (Application)'
    '810c84a8-4a9e-49e6-bf7d-12d183f40d01' = 'Mail.Read (Application)'
}

# Allowed Delegated Graph Scopes for User OAuth App
$DelegatedScopeIds = @(
    'e383f46e-2787-4529-855e-0e479a3ffac0', # Mail.Send (Delegated)
    '024d486e-b451-4ffa-833d-55600ff96a44', # Mail.ReadWrite (Delegated)
    '1ec239c2-d7c9-4623-a91a-a9775856bb36', # Calendars.ReadWrite (Delegated)
    '7427e0e9-2fba-42fe-b0c0-848c9e6a8182', # offline_access
    '37f7f235-527c-4136-accd-4a02d197296e', # openid
    '14dad69e-099b-42c9-810b-d002981feec1', # profile
    '64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0'  # email
)

# Exchange Online RBAC roles that grant mail send / full mailbox access
$BroadExchangeMailRoles = @(
    'Application Mail.Send',
    'Application Mail.ReadWrite',
    'Application Mail.Read',
    'Application Mail Full Access',
    'Application Exchange Full Access',
    'Application Mail.ReadBasic.All',
    'Application EWS.AccessAsApp'
)

if ($NotificationsMailbox.Trim().ToLowerInvariant() -eq $CanaryUserMailbox.Trim().ToLowerInvariant()) {
    throw 'NotificationsMailbox and CanaryUserMailbox MUST be distinct addresses.'
}
if ($CreateClientSecrets -and [string]::IsNullOrWhiteSpace($KeyVaultName)) {
    throw 'When -CreateClientSecrets is specified, -KeyVaultName is required so secrets are delivered directly to Azure Key Vault without touching stdout or disk.'
}

function Ensure-ModuleAvailable {
    param([Parameter(Mandatory = $true)][string]$Name)
    if (-not (Get-Module -ListAvailable -Name $Name)) {
        throw "Required PowerShell module '$Name' is not installed. Install with: Install-Module $Name -Scope CurrentUser"
    }
}

function Resolve-OrCreateEntraApp {
    param(
        [Parameter(Mandatory = $true)][string]$DisplayName,
        [string]$ExplicitAppId,
        [Parameter(Mandatory = $true)][string]$AppRoleLabel
    )
    if (-not [string]::IsNullOrWhiteSpace($ExplicitAppId)) {
        $matches = @(Get-MgApplication -Filter "appId eq '$($ExplicitAppId.Replace("'", "''"))'" -All -ErrorAction Stop)
        if ($matches.Count -ne 1) {
            throw "Explicit AppId '$ExplicitAppId' for $AppRoleLabel resolved $($matches.Count) applications (expected exactly 1)."
        }
        return $matches[0]
    }

    $escaped = $DisplayName.Replace("'", "''")
    $matches = @(Get-MgApplication -Filter "displayName eq '$escaped'" -All -ErrorAction Stop)
    if ($matches.Count -gt 1) {
        throw "Ambiguous Entra application lookup: found $($matches.Count) applications named '$DisplayName'. Re-run with an explicit AppId parameter (-NotificationsAppId / -UserOAuthAppId)."
    }
    if ($matches.Count -eq 1) {
        Write-Verbose "Found existing unique Entra app '$DisplayName' (AppId=$($matches[0].AppId))."
        return $matches[0]
    }
    if ($PSCmdlet.ShouldProcess($DisplayName, 'Create Microsoft Entra application registration')) {
        $created = New-MgApplication -DisplayName $DisplayName -SignInAudience 'AzureADMyOrg' -ErrorAction Stop
        Write-Host "Created Entra app '$DisplayName' (AppId=$($created.AppId))."
        return $created
    }
    return $null
}

function Ensure-ServicePrincipal {
    param([Parameter(Mandatory = $true)][string]$AppId)
    $matches = @(Get-MgServicePrincipal -Filter "appId eq '$($AppId.Replace("'", "''"))'" -All -ErrorAction Stop)
    if ($matches.Count -gt 1) {
        throw "Ambiguous ServicePrincipal lookup for AppId '$AppId' ($($matches.Count) found)."
    }
    if ($matches.Count -eq 1) {
        return $matches[0]
    }
    if ($PSCmdlet.ShouldProcess($AppId, 'Create Entra Service Principal')) {
        return New-MgServicePrincipal -AppId $AppId -ErrorAction Stop
    }
    return $null
}

function Assert-ZeroForbiddenGraphAppPermissions {
    param(
        [Parameter(Mandatory = $true)]$Application,
        [Parameter(Mandatory = $true)]$ServicePrincipal
    )
    # 1. Inspect Application RequiredResourceAccess (terminating error handling; never silently ignored)
    $freshApp = Get-MgApplication -ApplicationId $Application.Id -ErrorAction Stop
    foreach ($rra in @($freshApp.RequiredResourceAccess)) {
        if ($rra.ResourceAppId -eq $GraphResourceAppId) {
            foreach ($access in @($rra.ResourceAccess)) {
                if ($access.Type -eq 'Role' -and $ForbiddenGraphAppRoles.ContainsKey($access.Id)) {
                    throw "SECURITY VIOLATION: Notifications app '$($Application.DisplayName)' declares forbidden Entra Graph Application permission '$($ForbiddenGraphAppRoles[$access.Id])' ($($access.Id)). Remove it immediately."
                }
            }
        }
    }

    # 2. Inspect ALL granted ServicePrincipal AppRoleAssignments (fail closed on query error; -All prevents truncation)
    $assignments = @(Get-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $ServicePrincipal.Id -All -ErrorAction Stop)
    foreach ($assignment in $assignments) {
        if ($ForbiddenGraphAppRoles.ContainsKey($assignment.AppRoleId)) {
            throw "SECURITY VIOLATION: Notifications service principal '$($ServicePrincipal.Id)' holds forbidden Entra Graph Application grant '$($ForbiddenGraphAppRoles[$assignment.AppRoleId])' ($($assignment.AppRoleId)). Exchange RBAC is additive with Entra grants; revoke this Entra permission immediately."
        }
    }
}

function Ensure-KeyVaultSecretIdempotent {
    param(
        [Parameter(Mandatory = $true)][string]$ApplicationId,
        [Parameter(Mandatory = $true)][string]$CredentialDisplayName,
        [Parameter(Mandatory = $true)][string]$VaultName,
        [Parameter(Mandatory = $true)][string]$SecretName,
        [Parameter(Mandatory = $true)][bool]$ForceRotate
    )
    $app = Get-MgApplication -ApplicationId $ApplicationId -ErrorAction Stop
    $nowUtc = (Get-Date).ToUniversalTime()
    $existingManaged = @($app.PasswordCredentials | Where-Object { $_.DisplayName -eq $CredentialDisplayName })
    $existingValid = @($existingManaged | Where-Object { $_.EndDateTime -gt $nowUtc.AddDays(7) })

    # Only reuse an existing credential if Key Vault holds a matching secret tagged with the exact KeyId.
    if ($existingValid.Count -gt 0 -and -not $ForceRotate) {
        $kept = $existingValid | Sort-Object EndDateTime -Descending | Select-Object -First 1
        $kvSecret = Get-AzKeyVaultSecret -VaultName $VaultName -Name $SecretName -ErrorAction SilentlyContinue
        $kvKeyId = if ($kvSecret -and $kvSecret.Tags) { $kvSecret.Tags['KeyId'] } else { $null }
        if ($kvSecret -and $kvKeyId -eq [string]$kept.KeyId) {
            return [pscustomobject]@{
                Action        = 'ReusedExisting'
                KeyId         = $kept.KeyId
                ExpiresAtUtc  = $kept.EndDateTime
                KeyVaultName  = $VaultName
                SecretName    = $SecretName
                RetiredKeyIds = @()
            }
        }
    }

    if ($PSCmdlet.ShouldProcess("$ApplicationId -> KeyVault:$VaultName/$SecretName", 'Create/rotate client secret directly in Key Vault and retire superseded managed credentials')) {
        $added = Add-MgApplicationPassword -ApplicationId $ApplicationId -PasswordCredential @{
            DisplayName = $CredentialDisplayName
            EndDateTime = $nowUtc.AddMonths(12)
        } -ErrorAction Stop
        try {
            $secureVal = ConvertTo-SecureString -String $added.SecretText -AsPlainText -Force
            Set-AzKeyVaultSecret -VaultName $VaultName -Name $SecretName -SecretValue $secureVal -Tag @{ KeyId = [string]$added.KeyId } -ErrorAction Stop | Out-Null
        } catch {
            # Roll back newly minted Entra password if Key Vault write failed so no orphaned secret remains.
            Remove-MgApplicationPassword -ApplicationId $ApplicationId -KeyId $added.KeyId -ErrorAction SilentlyContinue
            throw
        } finally {
            $added.SecretText = $null
        }

        # Retire previous managed credentials AFTER Key Vault delivery succeeded.
        $retiredIds = @()
        foreach ($old in $existingManaged) {
            if ($old.KeyId -ne $added.KeyId) {
                Remove-MgApplicationPassword -ApplicationId $ApplicationId -KeyId $old.KeyId -ErrorAction Stop
                $retiredIds += [string]$old.KeyId
            }
        }

        return [pscustomobject]@{
            Action        = if ($existingManaged.Count -gt 0) { 'Rotated' } else { 'Created' }
            KeyId         = $added.KeyId
            ExpiresAtUtc  = $added.EndDateTime
            KeyVaultName  = $VaultName
            SecretName    = $SecretName
            RetiredKeyIds = $retiredIds
        }
    }
    return $null
}

function Normalize-ScopeFilter {
    param([string]$Filter)
    if ([string]::IsNullOrWhiteSpace($Filter)) { return '' }
    return (($Filter.Trim() -replace '\s+', ' ').ToLowerInvariant())
}

Ensure-ModuleAvailable -Name 'Microsoft.Graph.Applications'
Ensure-ModuleAvailable -Name 'Microsoft.Graph.Users'
Ensure-ModuleAvailable -Name 'ExchangeOnlineManagement'
if ($CreateClientSecrets) {
    Ensure-ModuleAvailable -Name 'Az.KeyVault'
}

Write-Host "Connecting to Microsoft Graph (TenantId=$TenantId)..."
Connect-MgGraph -TenantId $TenantId -Scopes @(
    'Application.ReadWrite.All',
    'AppRoleAssignment.ReadWrite.All',
    'User.ReadWrite.All'
) -NoWelcome -ErrorAction Stop

Write-Host 'Connecting to Exchange Online...'
Connect-ExchangeOnline -ShowBanner:$false -ErrorAction Stop

# Step 1: Notifications App (App-only via Exchange RBAC, ZERO Entra Graph Mail.* app permissions)
$notifApp = Resolve-OrCreateEntraApp -DisplayName $NotificationsAppName -ExplicitAppId $NotificationsAppId -AppRoleLabel 'Notifications'
$notifSp = if ($notifApp) { Ensure-ServicePrincipal -AppId $notifApp.AppId } else { $null }

# Step 2: Delegated User OAuth App
$userOAuthApp = Resolve-OrCreateEntraApp -DisplayName $UserOAuthAppName -ExplicitAppId $UserOAuthAppId -AppRoleLabel 'UserOAuth'
if ($notifApp -and $userOAuthApp -and $notifApp.AppId -eq $userOAuthApp.AppId) {
    throw "SECURITY VIOLATION: Notifications app and Delegated User OAuth app MUST be distinct Entra applications (both resolved to AppId '$($notifApp.AppId)')."
}

if ($userOAuthApp -and $PSCmdlet.ShouldProcess($userOAuthApp.DisplayName, 'Configure delegated Mail/Calendar OAuth permissions & redirect URIs')) {
    $resourceAccess = $DelegatedScopeIds | ForEach-Object { @{ Id = $_; Type = 'Scope' } }
    Update-MgApplication -ApplicationId $userOAuthApp.Id `
        -Web @{ RedirectUris = $RedirectUris } `
        -RequiredResourceAccess @(@{ ResourceAppId = $GraphResourceAppId; ResourceAccess = $resourceAccess }) `
        -ErrorAction Stop
    Ensure-ServicePrincipal -AppId $userOAuthApp.AppId | Out-Null
}

# Step 3: Strict fail-closed Entra permission audit on Notifications App & SP
if ($notifApp -and $notifSp) {
    Assert-ZeroForbiddenGraphAppPermissions -Application $notifApp -ServicePrincipal $notifSp
}

# Step 4: Shared Notifications Mailbox + verify SharedMailbox type BEFORE disabling sign-in via ExternalDirectoryObjectId
$existingMailbox = Get-EXOMailbox -Identity $NotificationsMailbox -ErrorAction SilentlyContinue
if (-not $existingMailbox) {
    if ($PSCmdlet.ShouldProcess($NotificationsMailbox, 'Create Shared Mailbox for Notifications')) {
        $alias = ($NotificationsMailbox -split '@')[0]
        $existingMailbox = New-Mailbox -Shared -Name 'MemberJunction Notifications' -Alias $alias -PrimarySmtpAddress $NotificationsMailbox -ErrorAction Stop
    }
}

if ($existingMailbox) {
    if ($existingMailbox.RecipientTypeDetails -ne 'SharedMailbox') {
        throw "SAFETY ABORT: Target mailbox '$NotificationsMailbox' has RecipientTypeDetails='$($existingMailbox.RecipientTypeDetails)' (expected 'SharedMailbox'). Refusing to disable sign-in on a non-shared mailbox."
    }
    if ([string]::IsNullOrWhiteSpace($existingMailbox.ExternalDirectoryObjectId)) {
        throw "SAFETY ABORT: Shared mailbox '$NotificationsMailbox' lacks ExternalDirectoryObjectId; refusing ambiguous Graph user lookup."
    }
    $mbxUser = Get-MgUser -UserId $existingMailbox.ExternalDirectoryObjectId -ErrorAction Stop
    if ($mbxUser.AccountEnabled -ne $false) {
        if ($PSCmdlet.ShouldProcess("$NotificationsMailbox ($($mbxUser.Id))", 'Disable interactive Entra sign-in on SharedMailbox account')) {
            Update-MgUser -UserId $mbxUser.Id -AccountEnabled:$false -ErrorAction Stop
        }
    }
}

# Step 5: Register Service Principal in Exchange Online
if ($notifApp -and $notifSp) {
    $exoSp = Get-ServicePrincipal -Identity $notifSp.Id -ErrorAction SilentlyContinue
    if (-not $exoSp) {
        if ($PSCmdlet.ShouldProcess($notifApp.DisplayName, 'Register Exchange Online Service Principal')) {
            New-ServicePrincipal -AppId $notifApp.AppId -ObjectId $notifSp.Id -DisplayName $notifApp.DisplayName -ErrorAction Stop | Out-Null
        }
    }
}

# Step 6: Exact single-mailbox ManagementScope
$expectedFilterRaw = "PrimarySmtpAddress -eq '$NotificationsMailbox'"
$allowedNormalizedFilters = @(
    (Normalize-ScopeFilter $expectedFilterRaw),
    (Normalize-ScopeFilter "($expectedFilterRaw)"),
    (Normalize-ScopeFilter "WindowsEmailAddress -eq '$NotificationsMailbox'"),
    (Normalize-ScopeFilter "(WindowsEmailAddress -eq '$NotificationsMailbox')")
)

$existingScope = Get-ManagementScope -Identity $ScopeName -ErrorAction SilentlyContinue
if ($existingScope) {
    $actualNormalized = Normalize-ScopeFilter ([string]$existingScope.RecipientRestrictionFilter)
    if (-not ($allowedNormalizedFilters -contains $actualNormalized)) {
        throw "SECURITY VIOLATION: Existing ManagementScope '$ScopeName' has overly broad or drifted filter '$($existingScope.RecipientRestrictionFilter)'. Expected exact single-mailbox filter '$expectedFilterRaw'."
    }
} else {
    if ($PSCmdlet.ShouldProcess($ScopeName, "Create Exchange ManagementScope limited strictly to $NotificationsMailbox")) {
        New-ManagementScope -Name $ScopeName -RecipientRestrictionFilter $expectedFilterRaw -ErrorAction Stop | Out-Null
    }
}

# Step 7: Scoped ManagementRoleAssignment + audit ALL assignments on this principal
if ($notifApp -and $notifSp) {
    $existingAssignment = Get-ManagementRoleAssignment -Identity $RoleAssignmentName -ErrorAction SilentlyContinue
    if ($existingAssignment) {
        $matchesApp = ($existingAssignment.App -eq $notifSp.Id) -or ($existingAssignment.App -eq $notifApp.AppId) -or ($existingAssignment.User -eq $notifSp.Id)
        if (-not $matchesApp -or $existingAssignment.Role -ne 'Application Mail.Send' -or $existingAssignment.CustomResourceScope -ne $ScopeName) {
            throw "SECURITY VIOLATION: Existing ManagementRoleAssignment '$RoleAssignmentName' drifted (App='$($existingAssignment.App)', Role='$($existingAssignment.Role)', Scope='$($existingAssignment.CustomResourceScope)'). Expected principal '$($notifSp.Id)', role 'Application Mail.Send', scope '$ScopeName'."
        }
    } else {
        if ($PSCmdlet.ShouldProcess($RoleAssignmentName, "Assign 'Application Mail.Send' scoped to '$ScopeName'")) {
            New-ManagementRoleAssignment -Name $RoleAssignmentName -Role 'Application Mail.Send' -App $notifApp.AppId -CustomResourceScope $ScopeName -ErrorAction Stop | Out-Null
        }
    }

    # Audit ALL role assignments on this service principal to ensure no broader mail role exists
    $allPrincipalAssignments = @(Get-ManagementRoleAssignment -RoleAssignee $notifSp.Id -ErrorAction Stop)
    foreach ($ra in $allPrincipalAssignments) {
        if ($BroadExchangeMailRoles -contains $ra.Role) {
            if ($ra.Role -ne 'Application Mail.Send' -or $ra.CustomResourceScope -ne $ScopeName) {
                throw "SECURITY VIOLATION: Notifications principal '$($notifApp.AppId)' holds unauthorized or unscoped Exchange role '$($ra.Role)' (Assignment='$($ra.Name)', Scope='$($ra.CustomResourceScope)')."
            }
        }
    }
}

# Step 8: Mandatory conclusive POSITIVE + NEGATIVE Test-ServicePrincipalAuthorization assertions
$verificationStatus = 'Skipped'
if (-not $SkipVerification -and $notifApp -and -not $WhatIfPreference) {
    Write-Host 'Running Exchange RBAC authorization assertions (note: newly created RBAC assignments can take 30-120 minutes to propagate)...'
    $posResults = @(Test-ServicePrincipalAuthorization -Identity $notifApp.AppId -Resource $NotificationsMailbox -ErrorAction Stop)
    if ($posResults.Count -eq 0) {
        throw "RBAC VERIFICATION FAILED: Positive Test-ServicePrincipalAuthorization returned no entries for '$NotificationsMailbox'. Wait 30-120 minutes for Exchange RBAC propagation and re-run."
    }
    $posAllowed = @($posResults | Where-Object { $_.RoleName -eq 'Application Mail.Send' -and $_.InScope -eq $true })
    if ($posAllowed.Count -eq 0) {
        throw "RBAC VERIFICATION FAILED: Notifications app is NOT conclusively authorized for 'Application Mail.Send' on '$NotificationsMailbox'. Wait 30-120 minutes for Exchange RBAC propagation and re-run."
    }

    $negResults = @(Test-ServicePrincipalAuthorization -Identity $notifApp.AppId -Resource $CanaryUserMailbox -ErrorAction Stop)
    if ($negResults.Count -eq 0) {
        throw "RBAC VERIFICATION FAILED: Negative Test-ServicePrincipalAuthorization returned empty results for canary mailbox '$CanaryUserMailbox' (inconclusive)."
    }
    $negAnyMailAllowed = @($negResults | Where-Object { ($BroadExchangeMailRoles -contains $_.RoleName) -and $_.InScope -eq $true })
    if ($negAnyMailAllowed.Count -gt 0) {
        $rolesList = ($negAnyMailAllowed | ForEach-Object { $_.RoleName }) -join ', '
        throw "SECURITY VIOLATION: Notifications app was granted in-scope mail permissions ($rolesList) on canary mailbox '$CanaryUserMailbox'!"
    }
    $verificationStatus = 'Passed'
    Write-Host "RBAC verification PASSED: allowed ONLY on '$NotificationsMailbox' and conclusively denied on '$CanaryUserMailbox'."
}

# Optional idempotent Key Vault secret delivery (ZERO plaintext secrets returned or printed)
$notifSecretMeta = $null
$userOAuthSecretMeta = $null
if ($CreateClientSecrets -and $notifApp -and $userOAuthApp) {
    $notifSecretMeta = Ensure-KeyVaultSecretIdempotent `
        -ApplicationId $notifApp.Id `
        -CredentialDisplayName 'MJ-Notifications-Managed' `
        -VaultName $KeyVaultName `
        -SecretName 'mj-notifications-client-secret' `
        -ForceRotate ([bool]$RotateSecrets)
    $userOAuthSecretMeta = Ensure-KeyVaultSecretIdempotent `
        -ApplicationId $userOAuthApp.Id `
        -CredentialDisplayName 'MJ-DelegatedMail-Managed' `
        -VaultName $KeyVaultName `
        -SecretName 'mj-delegated-mail-client-secret' `
        -ForceRotate ([bool]$RotateSecrets)
}

# Return non-secret identifiers and metadata ONLY (safe under Start-Transcript)
[pscustomobject]@{
    TenantId                     = $TenantId
    NotificationsMailbox         = $NotificationsMailbox
    CanaryUserMailbox            = $CanaryUserMailbox
    NotificationsAppId           = if ($notifApp) { $notifApp.AppId } else { $null }
    NotificationsObjectId        = if ($notifSp) { $notifSp.Id } else { $null }
    UserOAuthAppId               = if ($userOAuthApp) { $userOAuthApp.AppId } else { $null }
    ManagementScopeName          = $ScopeName
    ManagementRoleAssignmentName = $RoleAssignmentName
    RbacVerificationStatus       = $verificationStatus
    NotificationsSecretMetadata  = $notifSecretMeta
    UserOAuthSecretMetadata      = $userOAuthSecretMeta
    PropagationNotice            = 'Exchange Online Application RBAC changes can take 30-120 minutes to propagate globally.'
}
