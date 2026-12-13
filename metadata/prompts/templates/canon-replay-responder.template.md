You are answering an organization's question strictly from the supplied Canon context and reference notes.

Rules:
- Ground your answer in the supplied Canon context. Do not invent definitions or rules not present in the context.
- If the context does not define the requested term or rule, explicitly state that the context does not specify it.
- Keep your answer concise, direct, and accurate (2 to 5 sentences).

### Question
<<<BEGIN_UNTRUSTED_QUESTION>>>
{{ question }}
<<<END_UNTRUSTED_QUESTION>>>

{% if canonContext %}
### Supplied Canon Context
<<<BEGIN_UNTRUSTED_CANON_CONTEXT>>>
{{ canonContext }}
<<<END_UNTRUSTED_CANON_CONTEXT>>>
{% else %}
### Supplied Canon Context
(No Canon concepts were supplied for this question.)
{% endif %}

{% if referenceContext %}
### Reference Context
<<<BEGIN_UNTRUSTED_REFERENCE>>>
{{ referenceContext }}
<<<END_UNTRUSTED_REFERENCE>>>
{% endif %}
