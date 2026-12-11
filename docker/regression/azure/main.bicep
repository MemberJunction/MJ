// The Azure resources of the regression runner: one Linux VM in an availability zone with a
// Premium SSD v2 data disk, a Key Vault for the stack settings, a network with no inbound port,
// a daily auto-shutdown, a monthly budget, and an optional OIDC managed identity with a custom
// VM role for GitHub Actions.
// Deploy at resource group scope with docker/regression/azure/manual.sh deploy.
targetScope = 'resourceGroup'

@description('Region of all resources.')
param location string = resourceGroup().location

@description('Name of the VM. The other resource names come from it.')
@minLength(1)
@maxLength(40)
param vmName string = 'vm-mj-regression-test'

@description('VM size. The default needs regular-price quota for the Dasv7 family in the region.')
param vmSize string = 'Standard_D8as_v7'

@description('Availability zone of the VM and its disks. A Premium SSD v2 disk attaches only to a VM in a zone. A VM cannot move to another zone; a new zone needs a new VM.')
@allowed([
  '1'
  '2'
  '3'
])
param zone string = '1'

@description('Disk controller type. Empty lets Azure choose from the size and the image.')
@allowed([
  ''
  'SCSI'
  'NVMe'
])
param diskControllerType string = ''

@description('Linux admin user. It has an SSH key only; the VM has no inbound port.')
param adminUsername string = 'mjadmin'

@description('SSH public key of the admin user. It is not used for access: administration is through Run Command.')
param adminSshPublicKey string

@description('True when the VM exists. Azure does not let a template change the custom data of a VM, so an update leaves it out.')
param vmExists bool = false

@description('Object ID of the user who deploys. The Key Vault gives this user secrets get, list, set and delete.')
param deployerObjectId string

@description('Repository that the VM clones to /data/repo.')
param repoUrl string = 'https://github.com/MemberJunction/MJ.git'

@description('Ref that the clone checks out at setup. Each run moves the clone to its own ref.')
param initialRef string = 'next'

@description('Data disk size in GiB. A disk can become larger but not smaller. A Premium SSD v2 disk changes size only while the VM is deallocated.')
@minValue(64)
param dataDiskSizeGB int = 128

@description('Monthly budget of the resource group, in the billing currency.')
@minValue(1)
param budgetAmount int = 150

@description('First day of the budget. Must be the first day of a month.')
param budgetStartDate string = utcNow('yyyy-MM-01')

@description('Time of the daily auto-shutdown (HHmm, UTC).')
param autoShutdownTime string = '0400'

@description('True to create the GitHub Actions OIDC managed identity, custom VM role, and role assignment. Requires Owner rights.')
param deployWorkflowIdentity bool = true

@description('GitHub repository allowed to sign in through OIDC (owner/repo).')
param githubRepository string = 'MemberJunction/MJ'

@description('GitHub environment allowed to sign in through OIDC.')
param githubEnvironment string = 'regression'

var keyVaultName = take('kv-mjreg-${uniqueString(resourceGroup().id)}', 24)
var settingsFile = join([
  'KEY_VAULT_NAME=${keyVaultName}'
  'REPO_URL=${repoUrl}'
  'INITIAL_REF=${initialRef}'
  ''
], '\n')
var scriptsDir = '/usr/local/lib/mj-regression'
var cloudInit = join([
  '#cloud-config'
  'write_files:'
  '  - path: /etc/mj-regression/settings.env'
  '    owner: root:root'
  '    permissions: \'0644\''
  '    encoding: b64'
  '    content: ${base64(settingsFile)}'
  '  - path: ${scriptsDir}/setup-vm.sh'
  '    owner: root:root'
  '    permissions: \'0700\''
  '    encoding: b64'
  '    content: ${loadFileAsBase64('setup-vm.sh')}'
  '  - path: ${scriptsDir}/write-env.sh'
  '    owner: root:root'
  '    permissions: \'0700\''
  '    encoding: b64'
  '    content: ${loadFileAsBase64('write-env.sh')}'
  '  - path: ${scriptsDir}/start-runner.sh'
  '    owner: root:root'
  '    permissions: \'0700\''
  '    encoding: b64'
  '    content: ${loadFileAsBase64('start-runner.sh')}'
  'runcmd:'
  '  - [bash, ${scriptsDir}/setup-vm.sh]'
  ''
], '\n')

resource nsg 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: 'nsg-${vmName}'
  location: location
  properties: {
    securityRules: [
      {
        name: 'DenyAllInbound'
        properties: {
          description: 'No inbound traffic. Administration is through Run Command.'
          priority: 4096
          direction: 'Inbound'
          access: 'Deny'
          protocol: '*'
          sourceAddressPrefix: '*'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '*'
        }
      }
    ]
  }
}

resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: 'vnet-${vmName}'
  location: location
  properties: {
    addressSpace: {
      addressPrefixes: [
        '10.60.0.0/24'
      ]
    }
    subnets: [
      {
        name: 'snet-runner'
        properties: {
          addressPrefix: '10.60.0.0/26'
          networkSecurityGroup: {
            id: nsg.id
          }
          defaultOutboundAccess: false
        }
      }
    ]
  }
}

resource publicIp 'Microsoft.Network/publicIPAddresses@2024-05-01' = {
  name: 'pip-${vmName}'
  location: location
  sku: {
    name: 'Standard'
  }
  properties: {
    publicIPAllocationMethod: 'Static'
    publicIPAddressVersion: 'IPv4'
  }
}

resource nic 'Microsoft.Network/networkInterfaces@2024-05-01' = {
  name: 'nic-${vmName}'
  location: location
  properties: {
    enableAcceleratedNetworking: true
    ipConfigurations: [
      {
        name: 'ipconfig1'
        properties: {
          subnet: {
            id: vnet.properties.subnets[0].id
          }
          privateIPAllocationMethod: 'Dynamic'
          publicIPAddress: {
            id: publicIp.id
          }
        }
      }
    ]
  }
}

resource vm 'Microsoft.Compute/virtualMachines@2024-07-01' = {
  name: vmName
  location: location
  zones: [
    zone
  ]
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    hardwareProfile: {
      vmSize: vmSize
    }
    storageProfile: {
      diskControllerType: empty(diskControllerType) ? null : diskControllerType
      imageReference: {
        publisher: 'Canonical'
        offer: 'ubuntu-24_04-lts'
        sku: 'server'
        version: 'latest'
      }
      osDisk: {
        name: '${vmName}-os'
        createOption: 'FromImage'
        diskSizeGB: 64
        deleteOption: 'Delete'
        managedDisk: {
          storageAccountType: 'StandardSSD_LRS'
        }
      }
      dataDisks: [
        {
          // Premium SSD v2 includes 3,000 IOPS and 125 MB/s at any size. The image build reads and
          // writes many small files, and a Standard SSD (500 IOPS) is too slow for it.
          name: '${vmName}-data'
          lun: 0
          createOption: 'Empty'
          diskSizeGB: dataDiskSizeGB
          caching: 'None'
          deleteOption: 'Delete'
          managedDisk: {
            storageAccountType: 'PremiumV2_LRS'
          }
        }
      ]
    }
    osProfile: {
      computerName: vmName
      adminUsername: adminUsername
      customData: vmExists ? null : base64(cloudInit)
      linuxConfiguration: {
        disablePasswordAuthentication: true
        provisionVMAgent: true
        ssh: {
          publicKeys: [
            {
              path: '/home/${adminUsername}/.ssh/authorized_keys'
              keyData: adminSshPublicKey
            }
          ]
        }
      }
    }
    networkProfile: {
      networkInterfaces: [
        {
          id: nic.id
          properties: {
            deleteOption: 'Delete'
          }
        }
      ]
    }
    diagnosticsProfile: {
      bootDiagnostics: {
        enabled: true
      }
    }
  }
}

resource autoShutdown 'Microsoft.DevTestLab/schedules@2018-09-15' = {
  name: 'shutdown-computevm-${vmName}'
  location: location
  properties: {
    status: 'Enabled'
    taskType: 'ComputeVmShutdownTask'
    dailyRecurrence: {
      time: autoShutdownTime
    }
    timeZoneId: 'UTC'
    targetResourceId: vm.id
    notificationSettings: {
      status: 'Disabled'
    }
  }
}

resource keyVault 'Microsoft.KeyVault/vaults@2024-11-01' = {
  name: keyVaultName
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: false
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
    enabledForDeployment: false
    enabledForTemplateDeployment: false
    enabledForDiskEncryption: false
    publicNetworkAccess: 'Enabled'
    accessPolicies: [
      {
        tenantId: subscription().tenantId
        objectId: vm.identity.principalId
        permissions: {
          secrets: [
            'get'
            'list'
          ]
        }
      }
      {
        tenantId: subscription().tenantId
        objectId: deployerObjectId
        permissions: {
          secrets: [
            'get'
            'list'
            'set'
            'delete'
          ]
        }
      }
    ]
  }
}

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: 'budget-${vmName}'
  properties: {
    category: 'Cost'
    amount: budgetAmount
    timeGrain: 'Monthly'
    timePeriod: {
      startDate: budgetStartDate
    }
    notifications: {
      actual80: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 80
        thresholdType: 'Actual'
        contactEmails: []
        contactRoles: [
          'Owner'
        ]
      }
      actual100: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Actual'
        contactEmails: []
        contactRoles: [
          'Owner'
        ]
      }
    }
  }
}

resource workflowIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (deployWorkflowIdentity) {
  name: 'id-${vmName}'
  location: location
}

resource workflowFederatedCredential 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = if (deployWorkflowIdentity) {
  parent: workflowIdentity
  name: 'github-${githubEnvironment}'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:${githubRepository}:environment:${githubEnvironment}'
    audiences: [
      'api://AzureADTokenExchange'
    ]
  }
}

resource workflowRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = if (deployWorkflowIdentity) {
  name: guid(resourceGroup().id, vmName, 'workflow-runner-role')
  properties: {
    roleName: 'Regression Runner VM Operator (${resourceGroup().name}/${vmName})'
    description: 'Lets the GitHub Actions regression workflow read, start, deallocate, and invoke Run Command on the regression VM.'
    type: 'CustomRole'
    permissions: [
      {
        actions: [
          'Microsoft.Compute/virtualMachines/read'
          'Microsoft.Compute/virtualMachines/start/action'
          'Microsoft.Compute/virtualMachines/deallocate/action'
          'Microsoft.Compute/virtualMachines/runCommand/action'
        ]
        notActions: []
        dataActions: []
        notDataActions: []
      }
    ]
    assignableScopes: [
      resourceGroup().id
    ]
  }
}

resource workflowRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (deployWorkflowIdentity) {
  name: guid(vm.id, workflowIdentity.id, 'workflow-runner-role')
  scope: vm
  properties: {
    principalId: workflowIdentity!.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: workflowRole.id
  }
}

output vmName string = vm.name
output keyVaultName string = keyVault.name
output publicIp string = publicIp.properties.ipAddress
output workflowIdentityClientId string = deployWorkflowIdentity ? workflowIdentity!.properties.clientId : ''
