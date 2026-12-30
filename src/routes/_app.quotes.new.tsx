import { createFileRoute } from "@tanstack/react-router";
import { QuoteBuilder } from "@/components/quotes/quote-builder";

type NewQuoteSearch = {
  event?: string;
  date?: string;
};

export const Route = createFileRoute("/_app/quotes/new")({
  validateSearch: (search: Record<string, unknown>): NewQuoteSearch => ({
    event: typeof search.event === "string" ? search.event : undefined,
    date: typeof search.date === "string" ? search.date : undefined,
  }),
  component: NewQuotePage,
});

function NewQuotePage() {
  const { event, date } = Route.useSearch();
  return <QuoteBuilder initialEventId={event} initialDate={date} />;
}
