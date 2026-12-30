export type EventTransferredDetails = {
  eventType: string;
  eventDescription: string;
  descriptionManuallyEdited: boolean;
  startTime: string | null;
  endTime: string | null;
  warehouseTime: string | null;
  readyTime: string | null;
  venue: string | null;
  address: string | null;
  status: string | null;
  guestsCount: number | null;
};

export type QuoteEventDetailsSyncPayload = {
  eventId: string;
  quoteId: string;
  eventDescription: string;
  startTime: string | null;
  endTime: string | null;
  warehouseTime: string | null;
  readyTime: string | null;
  venue: string | null;
  address: string | null;
  status: string | null;
  guestsCount: number | null;
};
