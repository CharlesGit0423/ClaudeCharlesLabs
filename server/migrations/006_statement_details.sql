-- What a statement says about itself: dates, balances, whether it adds up, and other accounts in the same file.
alter table statement_imports add column summary jsonb not null default '{}';
-- carried: what was left of the previous bill after payments, as the bank's bill counts it. Null until a bank bill is imported.
alter table card_bills add column carried numeric(14,2), add column min_payment numeric(14,2);
-- The last day this account's balance was matched to the bank's.
alter table accounts add column balance_as_of date;
