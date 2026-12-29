-- Field descriptions that match how agent relationships and sub-agent payload paths behave at runtime.
-- Descriptions only: no schema change.

-- AIAgentRelationship.SubAgentInputMapping
EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'JSON object mapping parent payload paths to the related sub-agent''s starting payload paths: {"parentPath": "subAgentPath", "parent.nested": "subAgent.field"}. "*" as the parent path means the whole parent payload: {"*": "*"} starts the sub-agent with every top-level key of the parent payload, and {"*": "someKey"} puts the whole parent payload under someKey. If null, the sub-agent is started without a payload, and its StartingPayloadValidation is not run.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentRelationship',
    @level2type = N'COLUMN', @level2name = N'SubAgentInputMapping';
GO

-- AIAgentRelationship.SubAgentOutputMapping
EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'JSON object mapping the related sub-agent''s result paths to parent payload paths, applied when the sub-agent succeeds. Each value is a parent path string, or {"to": "parentPath", "merge": "update" | "replace"}. A string or "update" merges into what the parent holds: objects key by key and arrays position by position, so nothing is removed. "replace" overwrites the value at that path, so items and keys the sub-agent dropped are removed. "*" as the result path means the whole result; "*" as the target applies an object result at the root of the parent payload (with "replace", the parent payload becomes the result). "x[]" appends to the list x and cannot be combined with "replace". If null, the result is not merged into the parent payload.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentRelationship',
    @level2type = N'COLUMN', @level2name = N'SubAgentOutputMapping';
GO

-- AIAgentRelationship.MessageMode
EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'How much of the parent''s conversation the sub-agent receives: ''None'' (only context and the task message, the default), ''All'' (all of it), ''Latest'' (the most recent MaxMessages messages), ''Bookend'' (the first 2 messages, an omission marker, then the most recent MaxMessages-2). While the row is Active, its value applies to every dispatch of this parent and sub-agent pair, including one that runs the sub-agent child-style; it overrides the sub-agent''s own MessageMode. A row that is not Active is ignored.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentRelationship',
    @level2type = N'COLUMN', @level2name = N'MessageMode';
GO

-- AIAgentRelationship.MaxMessages
EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'Maximum number of conversation messages passed when MessageMode is ''Latest'' or ''Bookend''. NULL means no limit; ignored for ''None'' and ''All''. Must be greater than 0 when set. Like MessageMode, it applies to every dispatch of this parent and sub-agent pair while the row is Active.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentRelationship',
    @level2type = N'COLUMN', @level2name = N'MaxMessages';
GO

-- AIAgent.PayloadDownstreamPaths
EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'Set on the sub-agent, not the parent: JSON array of parent payload paths this agent receives when it runs as a child sub-agent. Use ["*"] for the whole parent payload, or paths like ["customer.id", "campaign.*"]. Not used when the agent is reached through an AIAgentRelationship row, which uses SubAgentInputMapping instead. Deprecated: superseded by Configuration.payload.downstreamPaths.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgent',
    @level2type = N'COLUMN', @level2name = N'PayloadDownstreamPaths';
GO

-- AIAgent.PayloadUpstreamPaths
EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'Set on the sub-agent, not the parent: JSON array of payload paths this agent may write back into its parent''s payload when it runs as a child sub-agent. Use ["*"] to allow all writes, or paths like ["analysis.results", "recommendations.*"]. Not used when the agent is reached through an AIAgentRelationship row, which uses SubAgentOutputMapping instead. Deprecated: superseded by Configuration.payload.upstreamPaths.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgent',
    @level2type = N'COLUMN', @level2name = N'PayloadUpstreamPaths';
GO
