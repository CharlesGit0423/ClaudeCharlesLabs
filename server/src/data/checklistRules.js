// Source: spec section 4.1 "Account Type & Dynamic Checklist Selector (F-401 to F-403)"
export const ACCOUNT_TYPES = [
  {
    id: 'PERSONAL_JOINT',
    label: 'Personal (Joint)',
    mandatoryForms: ['FORM_A'],
    requiredFiles: ['Passport scans', 'Proof of Address (issued < 3mo)'],
  },
  {
    id: 'PIC',
    label: 'Private Investment Company (PIC)',
    mandatoryForms: ['FORM_A', 'FORM_K'],
    requiredFiles: ['Articles of Association', 'Shareholder Registry', 'Incorporation Certificate'],
  },
  {
    id: 'TRUST',
    label: 'Trust (Express / Fiduciary)',
    mandatoryForms: ['FORM_T'],
    requiredFiles: ['Trust Deed extract', 'ID scans of Settlors and Trustees'],
  },
  {
    id: 'TRUSTEE_PARTNERSHIP',
    label: 'Trustee Partnership',
    mandatoryForms: ['FORM_T', 'FORM_R'],
    requiredFiles: ['Trustee Corp registration', 'Authorized Signatories register'],
  },
  {
    id: 'FOUNDATION',
    label: 'Foundation',
    mandatoryForms: ['FORM_S'],
    requiredFiles: ['Foundation Charter', 'Commercial Register extract', 'Board member IDs'],
  },
];

export const FORM_LABELS = {
  FORM_A: 'Form A (Beneficial Ownership)',
  FORM_K: 'Form K (Controlling Persons)',
  FORM_T: 'Form T (Trust Structure Declaration)',
  FORM_R: 'Form R (Fiduciary Accounts)',
  FORM_S: 'Form S (Foundation Declaration)',
};
