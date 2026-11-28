-- Document category for the supplier's (factory's) own invoice. Internal only: never client-visible.
alter type document_kind add value if not exists 'factory_invoice';
