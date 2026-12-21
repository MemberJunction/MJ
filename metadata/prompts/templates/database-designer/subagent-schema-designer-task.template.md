Subagent mode — called by "{{ agentName }}".
Design the entity schema(s) for {{ specLabel }} from the specification(s) below. Skip the Database Research Agent discovery step (the calling agent already did this research).

Specification(s):
{{ tableSpecsJson }}

{{ confirmNote }}
Write SchemaDesign.Tables[] (one SchemaDesignEntry per specification, with Prototype + TableDefinition + ModificationType for each) to payloadChangeRequest and return nextStep.type: "Success".