/** What a bulk route did with one item of the request. */
export const BULK_OUTCOMES = ['done', 'unchanged', 'failed'] as const;
export type BulkOutcome = (typeof BULK_OUTCOMES)[number];
