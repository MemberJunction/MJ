import { AssignSplitTestSubjectAction } from './AssignSplitTestSubjectAction';
import { ComputeSplitTestSnapshotsAction } from './ComputeSplitTestSnapshotsAction';
import { CreateAndPartitionSplitTestAction } from './CreateAndPartitionSplitTestAction';
import { GetSplitTestResultsAction } from './GetSplitTestResultsAction';

export { BaseSplitTestAction } from './BaseSplitTestAction';
export { CreateAndPartitionSplitTestAction } from './CreateAndPartitionSplitTestAction';
export { AssignSplitTestSubjectAction } from './AssignSplitTestSubjectAction';
export { ComputeSplitTestSnapshotsAction } from './ComputeSplitTestSnapshotsAction';
export { GetSplitTestResultsAction } from './GetSplitTestResultsAction';

/**
 * Retains all four Split Tests Core Action subclasses from bundler tree-shaking
 * so their `@RegisterClass(BaseAction, ...)` registrations stay active at runtime.
 */
export function LoadSplitTestActions(): void {
  void CreateAndPartitionSplitTestAction;
  void AssignSplitTestSubjectAction;
  void ComputeSplitTestSnapshotsAction;
  void GetSplitTestResultsAction;
}
