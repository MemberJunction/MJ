export * from './accounts';
export * from './contacts';

// List management, saved-record search and prospecting. These talk to a different
// Apollo base path from enrichment, and every write among them needs a master key
// — see ./generic/apollo-lists.types.ts for the API behaviours involved.
export * from './generic/apollo-lists.types';
export * from './lists/ApolloRESTClient';
export * from './lists/ApolloRESTBaseAction';
export * from './lists/ApolloListActions';
export * from './lists/ApolloSearchActions';
export * from './lists/ApolloMoveActions';
export * from './lists/credentials';
export * from './lists/params';

// Shared HTTP plumbing and the table-agnostic people client (bulk_match, organizations/enrich),
// which the enrichment actions and directory enrichment engines both use.
export * from './http/ApolloHttp';
export * from './people/apollo-people.types';
export * from './people/ApolloPeopleClient';

// Generic mover-safe cross-org person & organization sync engine and schema adapters.
export * from './sync/apollo-sync.types';
export * from './sync/apollo-identity';
export * from './sync/apollo-entity-helpers';
export * from './sync/ApolloPersonSyncEngine';
export * from './sync/FlatFKContactStoreAdapter';
export * from './sync/JunctionRelationshipStoreAdapter';

// ApolloEnrichContact this Action would use the www.apollo.io enrichment service and enrich a "contact" type of record. The parameters to this Action would be:
// EntityName - entity in question that contacts "contact" types of records
// EmailField - string - field name in the target entity that contains the email to be used for lookups
// FirstNameField - string 
// LastNameField - string
// AccountNameField - string
// EnrichmentFieldMapping - JSON - this JSON string would contain mappings for the wide array of enrichment outputs. The idea is that the outputs could include a wide array of things and this would map any of the scalar values that Apollo.io provides back to entity field names in the target entity
// EducationHistoryEntityName - string - optional - this would contain the name of the entity that will be used to stored the retrieved education history for each contact
// EmploymentHistoryEntityName - string - optional - would contain the name of the entity that will be used to store the retrieved employment history for each contact
// ApolloEnrichAccount - same idea and pattern as above, but would be for Account style entities
// Would appreciate feedback on (a) the approach to how we package this stuff and (b) the approach to params noted above.