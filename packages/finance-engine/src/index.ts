export type Currency='EUR'|'USD'; export type TransactionType='income'|'expense'|'transfer'|'refund'|'pending'|'reconciliation';
export type Scope='personal'|'business'|'mixed';
export type Transaction={id:string;date:string;account:string;description:string;amount:number;currency:Currency;type:TransactionType;category:string;scope:Scope;verified:boolean;note?:string};
export const sumByCurrency=(rows:Transaction[], currency:Currency, type:TransactionType)=>rows.filter(r=>r.currency===currency&&r.type===type).reduce((s,r)=>s+r.amount,0);
export const calculateNet=(rows:Transaction[], currency:Currency)=>sumByCurrency(rows,currency,'income')-sumByCurrency(rows,currency,'expense')+sumByCurrency(rows,currency,'refund');
export const calculateSpending=(rows:Transaction[], currency:Currency)=>sumByCurrency(rows,currency,'expense');
export const calculatePending=(rows:Transaction[], currency:Currency)=>rows.filter(r=>r.currency===currency&&r.type==='pending').reduce((s,r)=>s+r.amount,0);
export const formatMoney=(amount:number,currency:Currency='EUR')=>new Intl.NumberFormat('en-IE',{style:'currency',currency,maximumFractionDigits:2}).format(amount);
