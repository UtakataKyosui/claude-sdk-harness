export interface Invoice {
  id: string;
  email: string;
  status: "draft" | "issued";
}

export interface InvoiceStore {
  find(id: string): Promise<Invoice | undefined>;
  save(invoice: Invoice): Promise<void>;
  addHistory(id: string, event: string): Promise<void>;
}
