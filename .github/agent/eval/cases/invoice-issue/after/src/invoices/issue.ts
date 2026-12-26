import type { Invoice, InvoiceStore } from "./store.ts";

export async function issueInvoice(store: InvoiceStore, id: string): Promise<Invoice> {
  const invoice = await store.find(id);
  if (!invoice) throw new Error(`Invoice ${id} was not found`);
  if (invoice.status !== "draft") throw new Error(`Invoice ${id} is not a draft`);

  const issued: Invoice = { ...invoice, status: "issued" };
  await store.save(issued);
  store.addHistory(id, "issued");
  return issued;
}
