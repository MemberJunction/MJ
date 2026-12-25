/** Output of `Inbox.ListThreads` and `Inbox.Search`. */
export interface InboxListThreadsOutput {
  ThreadsJSON: string;
  ThreadSummariesJSON?: string;
  TotalCount: number;
}
