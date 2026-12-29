import { TestBed } from '@angular/core/testing';
import { DocumentCollaborationService } from '@memberjunction/ng-artifacts';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowStudioSessionService } from './workflow-studio-session.service';

function setup() {
    const commit = vi.fn().mockResolvedValue({Success:true});
    TestBed.configureTestingModule({providers:[
        WorkflowStudioSessionService,
        {provide:DocumentCollaborationService, useValue:{CommitInlineEditOnServer:commit}}
    ]});
    const session = TestBed.inject(WorkflowStudioSessionService);
    const route = vi.fn().mockResolvedValue({Success:true,Output:{ArtifactID:'icf'}});
    session.ProviderToUse = Object.assign(CreateFakeProvider(),{RouteOperation:route});
    const draft = CreateWorkflowDraft({Name:'ICF'});
    const version = {VersionID:'v1',Number:1,Draft:draft,Published:false,AgentID:null};
    return {commit,session,route,draft,version};
}

describe('Workflow Studio session', () => {
    it('routes all four operations on the supplied provider and propagates failures', async () => {
        const {session,route} = setup();
        const input = {ArtifactID:'icf',ArtifactVersionID:'v1',ContentHash:'reviewed',LiveFingerprint:null};
        await session.OpenDraft({Name:'ICF'});
        await session.Preview({ArtifactID:'icf',AllowAIExecution:false});
        await session.PreparePublish({ArtifactID:'icf'});
        route.mockResolvedValueOnce({Success:false,ErrorMessage:'Live workflow changed'});
        await expect(session.Publish(input)).rejects.toThrow('Live workflow changed');
        expect(route.mock.calls).toEqual([
            ['Workflow.OpenDraft',{Name:'ICF'}],
            ['Workflow.Preview',{ArtifactID:'icf',AllowAIExecution:false}],
            ['Workflow.PreparePublish',{ArtifactID:'icf'}],
            ['Workflow.Publish',input]
        ]);
    });

    it('projects input schemas and checks the explicit account binding against the current user and required scopes', async () => {
        const {session} = setup();
        const fields = {Name:'Topic',Type:'Input',IsArray:false,IsRequired:true,ValueType:'Scalar',
            Description:'ICF brief',ValueSchema:'{"type":"string"}'};
        const types = [{ID:'icf',Name:'ICF',Code:'ICF'},{ID:'brief',Name:'ICF brief',Code:'Brief'}];
        const account = {TypeID:'brief',Status:'Connected',GrantedScopes:'read'};
        const user = 'icf-reviewer';
        session.ProviderToUse = CreateFakeProvider<typeof fields | typeof types[number] | typeof account>({
            currentUser:{ID:user,Name:'Claire Dubois'},
            runViewResults:query => {
                if (query.EntityName === 'MJ: Action Params') return [fields];
                if (query.EntityName === 'MJ: User Connected Account Types') return types;
                expect(query.EntityName).toBe('MJ: User Connected Accounts');
                expect(query.Parameters).toEqual({user});
                expect(query.Fields).toEqual(['ID','TypeID','Status','GrantedScopes']);
                return [account];
            }
        });
        const step = {Name:'ICF brief',StepType:'Action',StartingStep:true,ActionID:'brief',
            Configuration:{accountTypeID:'brief',requiredScopes:['read','write']}};
        const binding = await session.Inspector(step,{ID:'brief',Name:'ICF brief'});
        expect(binding.Params).toEqual([fields]);
        expect(binding.Account).toMatchObject({TypeID:'brief',Status:'Missing scopes',RequiredScopes:['read','write']});
        account.GrantedScopes = '["read","write"]';
        expect((await session.Inspector(step)).Account?.Status).toBe('Connected');
    });

    it('refuses a stale write and reuses an already committed equivalent version', async () => {
        const {session,commit,version} = setup();
        vi.spyOn(session,'Latest').mockResolvedValue(version);
        await expect(session.Save('icf',CreateWorkflowDraft({Name:'ICF brief'}),'v0')).rejects.toThrow('Refresh');
        expect(await session.Save('icf',version.Draft,'v0')).toBe(version);
        expect(commit).not.toHaveBeenCalled();
    });

    it('verifies the actual stored draft before acknowledging an inline edit', async () => {
        const {session,commit,version} = setup();
        const next = CreateWorkflowDraft({Name:'ICF brief'});
        vi.spyOn(session,'Latest').mockResolvedValueOnce(version).mockResolvedValue({...version,VersionID:'v2'});
        await expect(session.Save('icf',next,'v1')).rejects.toThrow('Another edit');
        expect(commit).toHaveBeenCalledWith('icf',JSON.stringify(next),true,session.ProviderToUse);
    });
});
