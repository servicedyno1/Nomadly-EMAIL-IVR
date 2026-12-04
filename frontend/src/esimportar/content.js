// Editable site copy. Plans and prices are placeholders until launch.
const IMG = 'https://static.prod-images.emergentagent.com/jobs/df48e6cb-c76c-423f-b085-0f3b9aa6df96/images';

export const BRAND = {
  name: 'ESIMPORTAR',
  legal: 'ESIMPORTAR LLC',
  address: ['7901 4th St N, Ste 300', 'St. Petersburg, FL 33702'],
  email: 'hello@esimportar.com',
};

export const ART = {
  hero: `${IMG}/7255bcbaa5615ec8985e701f0f53b1719c9e459b6cb9ae43ea654f59ac9e7509.jpeg`,
  travel: `${IMG}/8ffef91883ac632a87ab3a6ea4c1c9cc670b0c52c36927656654829018072f4d.jpeg`,
  qr: `${IMG}/0960e3927ebc72176336dd3233664a9d702da469159109f30f13e18f092551b0.jpeg`,
};

export const NAV = [
  { id: 'plans', label: 'Plans' },
  { id: 'travel', label: 'Travel eSIM' },
  { id: 'how', label: 'How it works' },
  { id: 'faq', label: 'FAQ' },
];

export const STATS = [
  { value: '180+', label: 'countries' },
  { value: '~2 min', label: 'to install' },
  { value: 'No', label: 'contracts' },
];

export const EVERYDAY = [
  { id: 'starter', name: 'Starter', price: 15, per: 'month', blurb: 'For light use and staying reachable.', features: ['Talk & text', '2 GB data', 'Keep or get a number', 'Instant QR delivery'] },
  { id: 'standard', name: 'Standard', price: 25, per: 'month', popular: true, blurb: 'The everyday plan most people pick.', features: ['Unlimited talk & text', '15 GB data', 'Keep or get a number', 'Instant QR delivery'] },
  { id: 'unlimited', name: 'Unlimited', price: 40, per: 'month', blurb: 'Stream, share and never count.', features: ['Unlimited talk & text', 'Unlimited data', 'Keep or get a number', 'Instant QR delivery'] },
];

export const TRAVEL = [
  { id: 'europe', name: 'Europe', flag: 'eu', price: 9, data: '3 GB', days: 15 },
  { id: 'usa', name: 'United States', flag: 'us', price: 12, data: '5 GB', days: 30 },
  { id: 'asia', name: 'Asia', flag: null, flags: ['jp', 'kr', 'sg', 'th'], price: 14, data: '5 GB', days: 30 },
  { id: 'global', name: 'Global', flag: null, price: 39, data: '10 GB', days: 30 },
];

export const STEPS = [
  { n: '01', title: 'Choose a plan', text: 'Pick an everyday mobile plan or a travel data pack for where you are headed.' },
  { n: '02', title: 'Scan the QR code', text: 'Your eSIM QR code arrives right after checkout. Scan it from your phone settings.' },
  { n: '03', title: 'Get connected', text: 'Switch the line on and you are online — no store visit, no plastic SIM.' },
];

export const WHY = [
  { icon: 'receipt', title: 'Transparent pricing', text: 'One clear price per plan. No activation fees and no surprise roaming charges.' },
  { icon: 'zap', title: 'Instant delivery', text: 'Your QR code is delivered online, so you can install it before you even leave home.' },
  { icon: 'phone', title: 'Your number, your way', text: 'Keep the number you have or get a new one — and use it from your browser too.' },
  { icon: 'support', title: 'Friendly support', text: 'Real people help you install, switch phones or pick the right plan.' },
];

export const FAQ = [
  { q: 'What is an eSIM?', a: 'An eSIM is a digital SIM built into your phone. Instead of inserting a plastic card, you scan a QR code and the plan installs in a couple of minutes.' },
  { q: 'Is my phone compatible?', a: 'Most phones released since 2019 support eSIM, including recent iPhone, Google Pixel and Samsung Galaxy models. Your phone also needs to be carrier-unlocked.' },
  { q: 'How fast do I get my QR code?', a: 'Right after checkout. It is shown on screen and sent to your email so you can install it whenever you are ready.' },
  { q: 'Can I keep my current number?', a: 'Yes. Everyday plans let you bring your existing number or get a brand-new one.' },
  { q: 'Can I use a travel plan alongside my home SIM?', a: 'Yes. Most phones hold more than one line, so you can keep your home number for calls and texts while the travel eSIM handles data.' },
  { q: 'Are there contracts?', a: 'No. Everyday plans are month to month and travel packs end when their days run out.' },
];
