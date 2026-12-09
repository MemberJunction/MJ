---
"@memberjunction/integration-engine": patch
---

Add `ConnectorRunRecorder` and `ClassifyFailureCause` to the integration engine. The recorder collects the HTTP calls, the result of each object and the schema drift of one connector run and builds a typed run summary. `ClassifyFailureCause` gives each error one cause (credential, vendor, configuration, platform, connector or unknown), so that a failure rate can show the part that the connector is responsible for. Nothing calls the recorder yet and no data is stored or sent.
