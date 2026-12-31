# IT: Flow DAG Step (integration-test prompt — scripted, never run against a live model)

Every line below must render the same whether the flow runs inside an agent run or on the task-graph
dispatcher. The bundle reads what lies between the two markers.

[[FLOW-DATA]]
payload field: {{ payload.lead.name }}
older name field: {{ _CURRENT_PAYLOAD.lead.name }}
payload list item: {{ payload.lead.answers[1].text }}
payload whole: {{ payload | safe }}
older name whole: {{ _CURRENT_PAYLOAD | safe }}
payload dumped: {{ payload | dump | safe }}
run data field: {{ origin.channel }}
[[/FLOW-DATA]]
