# RecordCardGrid Functional Requirements

## Purpose
Present entity records in a scannable card layout when users switch views into card mode or embed record card galleries inside dashboards.

## Capabilities
- Derives title, subtitle, badge, description, and up to 4 display fields from entity metadata via `utilities.views.GenerateCardTemplate`.
- Formats numeric, date, and value-list values via `utilities.views.FormatFieldValue`.
- Fires `cardClick` and automatically invokes `callbacks.OpenEntityRecord` when primary keys exist.
