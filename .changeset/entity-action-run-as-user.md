---
"@memberjunction/actions": minor
"@memberjunction/actions-base": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

`EntityAction.RunAsUserID` (new column, migration `V202611231144__v6.3.x__EntityAction_RunAsUserID`) names a service principal a binding runs as, inline or durable, instead of the user who saved the record. It applies only to record events the database provider's lifecycle dispatch fires (`Validate`, `Before*`, `After*`, marked by the new `EntityActionInvocationParams.DispatchedByRecordEvent`); `RunEntityAction`, View/List fan-outs and direct calls run as their caller. `WellKnownUserSource.GetServicePrincipal` resolves only an active user that is neither the system user nor an Owner, and a principal that does not resolve stops the binding rather than falling back to the saving user. The new `MJEntityActionEntityServer` refuses a non-Owner save that sets, changes or clears `RunAsUserID`, `ReplayOnly` included.
