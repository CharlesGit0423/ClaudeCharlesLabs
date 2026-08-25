// Seed universe: real, publicly-known S&P 500-style constituents (ticker / name / GICS
// sector) used only to make the demo data recognizable. All prices, fundamentals,
// technicals and index weights derived from this seed are SYNTHETIC — generated
// deterministically for demonstration purposes. See lib/data/generate.ts.

export type Sector =
  | "Information Technology"
  | "Health Care"
  | "Financials"
  | "Consumer Discretionary"
  | "Communication Services"
  | "Industrials"
  | "Consumer Staples"
  | "Energy"
  | "Utilities"
  | "Real Estate"
  | "Materials";

export const GICS_SECTORS: Sector[] = [
  "Information Technology",
  "Health Care",
  "Financials",
  "Consumer Discretionary",
  "Communication Services",
  "Industrials",
  "Consumer Staples",
  "Energy",
  "Utilities",
  "Real Estate",
  "Materials",
];

export interface CompanySeed {
  ticker: string;
  name: string;
  sector: Sector;
  subIndustry: string;
  /** Relative size tier used to scale synthetic market cap. 1 = mega cap ... 4 = smaller. */
  tier: 1 | 2 | 3 | 4;
}

export const COMPANY_SEEDS: CompanySeed[] = [
  // --- Information Technology ---
  { ticker: "AAPL", name: "Apple Inc.", sector: "Information Technology", subIndustry: "Technology Hardware", tier: 1 },
  { ticker: "MSFT", name: "Microsoft Corporation", sector: "Information Technology", subIndustry: "Systems Software", tier: 1 },
  { ticker: "NVDA", name: "NVIDIA Corporation", sector: "Information Technology", subIndustry: "Semiconductors", tier: 1 },
  { ticker: "AVGO", name: "Broadcom Inc.", sector: "Information Technology", subIndustry: "Semiconductors", tier: 1 },
  { ticker: "ORCL", name: "Oracle Corporation", sector: "Information Technology", subIndustry: "Application Software", tier: 2 },
  { ticker: "CRM", name: "Salesforce, Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 2 },
  { ticker: "ADBE", name: "Adobe Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 2 },
  { ticker: "AMD", name: "Advanced Micro Devices, Inc.", sector: "Information Technology", subIndustry: "Semiconductors", tier: 2 },
  { ticker: "CSCO", name: "Cisco Systems, Inc.", sector: "Information Technology", subIndustry: "Communications Equipment", tier: 2 },
  { ticker: "ACN", name: "Accenture plc", sector: "Information Technology", subIndustry: "IT Consulting", tier: 2 },
  { ticker: "IBM", name: "International Business Machines Corp.", sector: "Information Technology", subIndustry: "IT Services", tier: 2 },
  { ticker: "TXN", name: "Texas Instruments Incorporated", sector: "Information Technology", subIndustry: "Semiconductors", tier: 2 },
  { ticker: "QCOM", name: "QUALCOMM Incorporated", sector: "Information Technology", subIndustry: "Semiconductors", tier: 2 },
  { ticker: "INTU", name: "Intuit Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 2 },
  { ticker: "NOW", name: "ServiceNow, Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 2 },
  { ticker: "AMAT", name: "Applied Materials, Inc.", sector: "Information Technology", subIndustry: "Semiconductor Equipment", tier: 2 },
  { ticker: "MU", name: "Micron Technology, Inc.", sector: "Information Technology", subIndustry: "Semiconductors", tier: 2 },
  { ticker: "LRCX", name: "Lam Research Corporation", sector: "Information Technology", subIndustry: "Semiconductor Equipment", tier: 3 },
  { ticker: "PANW", name: "Palo Alto Networks, Inc.", sector: "Information Technology", subIndustry: "Systems Software", tier: 3 },
  { ticker: "KLAC", name: "KLA Corporation", sector: "Information Technology", subIndustry: "Semiconductor Equipment", tier: 3 },
  { ticker: "ADI", name: "Analog Devices, Inc.", sector: "Information Technology", subIndustry: "Semiconductors", tier: 3 },
  { ticker: "SNPS", name: "Synopsys, Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 3 },
  { ticker: "CDNS", name: "Cadence Design Systems, Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 3 },
  { ticker: "MRVL", name: "Marvell Technology, Inc.", sector: "Information Technology", subIndustry: "Semiconductors", tier: 3 },
  { ticker: "FTNT", name: "Fortinet, Inc.", sector: "Information Technology", subIndustry: "Systems Software", tier: 3 },
  { ticker: "ANET", name: "Arista Networks, Inc.", sector: "Information Technology", subIndustry: "Communications Equipment", tier: 3 },

  // --- Health Care ---
  { ticker: "LLY", name: "Eli Lilly and Company", sector: "Health Care", subIndustry: "Pharmaceuticals", tier: 1 },
  { ticker: "UNH", name: "UnitedHealth Group Incorporated", sector: "Health Care", subIndustry: "Managed Health Care", tier: 1 },
  { ticker: "JNJ", name: "Johnson & Johnson", sector: "Health Care", subIndustry: "Pharmaceuticals", tier: 2 },
  { ticker: "ABBV", name: "AbbVie Inc.", sector: "Health Care", subIndustry: "Biotechnology", tier: 2 },
  { ticker: "MRK", name: "Merck & Co., Inc.", sector: "Health Care", subIndustry: "Pharmaceuticals", tier: 2 },
  { ticker: "ABT", name: "Abbott Laboratories", sector: "Health Care", subIndustry: "Health Care Equipment", tier: 2 },
  { ticker: "TMO", name: "Thermo Fisher Scientific Inc.", sector: "Health Care", subIndustry: "Life Sciences Tools", tier: 2 },
  { ticker: "PFE", name: "Pfizer Inc.", sector: "Health Care", subIndustry: "Pharmaceuticals", tier: 2 },
  { ticker: "DHR", name: "Danaher Corporation", sector: "Health Care", subIndustry: "Life Sciences Tools", tier: 2 },
  { ticker: "ISRG", name: "Intuitive Surgical, Inc.", sector: "Health Care", subIndustry: "Health Care Equipment", tier: 2 },
  { ticker: "AMGN", name: "Amgen Inc.", sector: "Health Care", subIndustry: "Biotechnology", tier: 2 },
  { ticker: "BSX", name: "Boston Scientific Corporation", sector: "Health Care", subIndustry: "Health Care Equipment", tier: 3 },
  { ticker: "SYK", name: "Stryker Corporation", sector: "Health Care", subIndustry: "Health Care Equipment", tier: 3 },
  { ticker: "GILD", name: "Gilead Sciences, Inc.", sector: "Health Care", subIndustry: "Biotechnology", tier: 3 },
  { ticker: "VRTX", name: "Vertex Pharmaceuticals Incorporated", sector: "Health Care", subIndustry: "Biotechnology", tier: 3 },
  { ticker: "MDT", name: "Medtronic plc", sector: "Health Care", subIndustry: "Health Care Equipment", tier: 3 },
  { ticker: "CI", name: "The Cigna Group", sector: "Health Care", subIndustry: "Managed Health Care", tier: 3 },
  { ticker: "REGN", name: "Regeneron Pharmaceuticals, Inc.", sector: "Health Care", subIndustry: "Biotechnology", tier: 3 },
  { ticker: "CVS", name: "CVS Health Corporation", sector: "Health Care", subIndustry: "Health Care Services", tier: 3 },
  { ticker: "ZTS", name: "Zoetis Inc.", sector: "Health Care", subIndustry: "Pharmaceuticals", tier: 3 },
  { ticker: "HCA", name: "HCA Healthcare, Inc.", sector: "Health Care", subIndustry: "Health Care Facilities", tier: 3 },

  // --- Financials ---
  { ticker: "BRK.B", name: "Berkshire Hathaway Inc.", sector: "Financials", subIndustry: "Multi-Sector Holdings", tier: 1 },
  { ticker: "JPM", name: "JPMorgan Chase & Co.", sector: "Financials", subIndustry: "Diversified Banks", tier: 1 },
  { ticker: "V", name: "Visa Inc.", sector: "Financials", subIndustry: "Transaction & Payment Processing", tier: 1 },
  { ticker: "MA", name: "Mastercard Incorporated", sector: "Financials", subIndustry: "Transaction & Payment Processing", tier: 1 },
  { ticker: "BAC", name: "Bank of America Corporation", sector: "Financials", subIndustry: "Diversified Banks", tier: 2 },
  { ticker: "WFC", name: "Wells Fargo & Company", sector: "Financials", subIndustry: "Diversified Banks", tier: 2 },
  { ticker: "GS", name: "The Goldman Sachs Group, Inc.", sector: "Financials", subIndustry: "Investment Banking & Brokerage", tier: 2 },
  { ticker: "MS", name: "Morgan Stanley", sector: "Financials", subIndustry: "Investment Banking & Brokerage", tier: 2 },
  { ticker: "SPGI", name: "S&P Global Inc.", sector: "Financials", subIndustry: "Financial Exchanges & Data", tier: 2 },
  { ticker: "AXP", name: "American Express Company", sector: "Financials", subIndustry: "Consumer Finance", tier: 2 },
  { ticker: "BLK", name: "BlackRock, Inc.", sector: "Financials", subIndustry: "Asset Management", tier: 2 },
  { ticker: "C", name: "Citigroup Inc.", sector: "Financials", subIndustry: "Diversified Banks", tier: 2 },
  { ticker: "SCHW", name: "The Charles Schwab Corporation", sector: "Financials", subIndustry: "Investment Banking & Brokerage", tier: 3 },
  { ticker: "CB", name: "Chubb Limited", sector: "Financials", subIndustry: "Property & Casualty Insurance", tier: 3 },
  { ticker: "PGR", name: "Progressive Corporation", sector: "Financials", subIndustry: "Property & Casualty Insurance", tier: 3 },
  { ticker: "PYPL", name: "PayPal Holdings, Inc.", sector: "Financials", subIndustry: "Transaction & Payment Processing", tier: 3 },
  { ticker: "ICE", name: "Intercontinental Exchange, Inc.", sector: "Financials", subIndustry: "Financial Exchanges & Data", tier: 3 },
  { ticker: "USB", name: "U.S. Bancorp", sector: "Financials", subIndustry: "Regional Banks", tier: 3 },
  { ticker: "PNC", name: "The PNC Financial Services Group", sector: "Financials", subIndustry: "Regional Banks", tier: 3 },
  { ticker: "AIG", name: "American International Group, Inc.", sector: "Financials", subIndustry: "Multi-line Insurance", tier: 3 },

  // --- Consumer Discretionary ---
  { ticker: "AMZN", name: "Amazon.com, Inc.", sector: "Consumer Discretionary", subIndustry: "Broadline Retail", tier: 1 },
  { ticker: "TSLA", name: "Tesla, Inc.", sector: "Consumer Discretionary", subIndustry: "Automobile Manufacturers", tier: 1 },
  { ticker: "HD", name: "The Home Depot, Inc.", sector: "Consumer Discretionary", subIndustry: "Home Improvement Retail", tier: 1 },
  { ticker: "MCD", name: "McDonald's Corporation", sector: "Consumer Discretionary", subIndustry: "Restaurants", tier: 2 },
  { ticker: "LOW", name: "Lowe's Companies, Inc.", sector: "Consumer Discretionary", subIndustry: "Home Improvement Retail", tier: 2 },
  { ticker: "BKNG", name: "Booking Holdings Inc.", sector: "Consumer Discretionary", subIndustry: "Hotels, Resorts & Cruise Lines", tier: 2 },
  { ticker: "TJX", name: "The TJX Companies, Inc.", sector: "Consumer Discretionary", subIndustry: "Apparel Retail", tier: 2 },
  { ticker: "NKE", name: "NIKE, Inc.", sector: "Consumer Discretionary", subIndustry: "Apparel, Accessories & Footwear", tier: 2 },
  { ticker: "SBUX", name: "Starbucks Corporation", sector: "Consumer Discretionary", subIndustry: "Restaurants", tier: 2 },
  { ticker: "ORLY", name: "O'Reilly Automotive, Inc.", sector: "Consumer Discretionary", subIndustry: "Automotive Retail", tier: 3 },
  { ticker: "CMG", name: "Chipotle Mexican Grill, Inc.", sector: "Consumer Discretionary", subIndustry: "Restaurants", tier: 3 },
  { ticker: "MAR", name: "Marriott International, Inc.", sector: "Consumer Discretionary", subIndustry: "Hotels, Resorts & Cruise Lines", tier: 3 },
  { ticker: "GM", name: "General Motors Company", sector: "Consumer Discretionary", subIndustry: "Automobile Manufacturers", tier: 3 },
  { ticker: "F", name: "Ford Motor Company", sector: "Consumer Discretionary", subIndustry: "Automobile Manufacturers", tier: 4 },
  { ticker: "RCL", name: "Royal Caribbean Cruises Ltd.", sector: "Consumer Discretionary", subIndustry: "Hotels, Resorts & Cruise Lines", tier: 3 },

  // --- Communication Services ---
  { ticker: "GOOGL", name: "Alphabet Inc. (Class A)", sector: "Communication Services", subIndustry: "Interactive Media & Services", tier: 1 },
  { ticker: "META", name: "Meta Platforms, Inc.", sector: "Communication Services", subIndustry: "Interactive Media & Services", tier: 1 },
  { ticker: "NFLX", name: "Netflix, Inc.", sector: "Communication Services", subIndustry: "Movies & Entertainment", tier: 1 },
  { ticker: "DIS", name: "The Walt Disney Company", sector: "Communication Services", subIndustry: "Entertainment", tier: 2 },
  { ticker: "TMUS", name: "T-Mobile US, Inc.", sector: "Communication Services", subIndustry: "Wireless Telecommunication", tier: 2 },
  { ticker: "CMCSA", name: "Comcast Corporation", sector: "Communication Services", subIndustry: "Cable & Satellite", tier: 2 },
  { ticker: "VZ", name: "Verizon Communications Inc.", sector: "Communication Services", subIndustry: "Integrated Telecommunication", tier: 2 },
  { ticker: "T", name: "AT&T Inc.", sector: "Communication Services", subIndustry: "Integrated Telecommunication", tier: 2 },
  { ticker: "EA", name: "Electronic Arts Inc.", sector: "Communication Services", subIndustry: "Interactive Home Entertainment", tier: 3 },
  { ticker: "WBD", name: "Warner Bros. Discovery, Inc.", sector: "Communication Services", subIndustry: "Entertainment", tier: 4 },

  // --- Industrials ---
  { ticker: "GE", name: "GE Aerospace", sector: "Industrials", subIndustry: "Aerospace & Defense", tier: 1 },
  { ticker: "CAT", name: "Caterpillar Inc.", sector: "Industrials", subIndustry: "Construction Machinery", tier: 2 },
  { ticker: "RTX", name: "RTX Corporation", sector: "Industrials", subIndustry: "Aerospace & Defense", tier: 2 },
  { ticker: "HON", name: "Honeywell International Inc.", sector: "Industrials", subIndustry: "Industrial Conglomerates", tier: 2 },
  { ticker: "UNP", name: "Union Pacific Corporation", sector: "Industrials", subIndustry: "Rail Transportation", tier: 2 },
  { ticker: "BA", name: "The Boeing Company", sector: "Industrials", subIndustry: "Aerospace & Defense", tier: 2 },
  { ticker: "ADP", name: "Automatic Data Processing, Inc.", sector: "Industrials", subIndustry: "Human Resource & Employment Services", tier: 2 },
  { ticker: "LMT", name: "Lockheed Martin Corporation", sector: "Industrials", subIndustry: "Aerospace & Defense", tier: 2 },
  { ticker: "DE", name: "Deere & Company", sector: "Industrials", subIndustry: "Agricultural & Farm Machinery", tier: 2 },
  { ticker: "UPS", name: "United Parcel Service, Inc.", sector: "Industrials", subIndustry: "Air Freight & Logistics", tier: 3 },
  { ticker: "NOC", name: "Northrop Grumman Corporation", sector: "Industrials", subIndustry: "Aerospace & Defense", tier: 3 },
  { ticker: "GD", name: "General Dynamics Corporation", sector: "Industrials", subIndustry: "Aerospace & Defense", tier: 3 },
  { ticker: "CSX", name: "CSX Corporation", sector: "Industrials", subIndustry: "Rail Transportation", tier: 3 },
  { ticker: "ITW", name: "Illinois Tool Works Inc.", sector: "Industrials", subIndustry: "Industrial Machinery", tier: 3 },
  { ticker: "EMR", name: "Emerson Electric Co.", sector: "Industrials", subIndustry: "Electrical Components", tier: 3 },

  // --- Consumer Staples ---
  { ticker: "WMT", name: "Walmart Inc.", sector: "Consumer Staples", subIndustry: "Consumer Staples Merchandise Retail", tier: 1 },
  { ticker: "COST", name: "Costco Wholesale Corporation", sector: "Consumer Staples", subIndustry: "Consumer Staples Merchandise Retail", tier: 1 },
  { ticker: "PG", name: "The Procter & Gamble Company", sector: "Consumer Staples", subIndustry: "Household Products", tier: 1 },
  { ticker: "KO", name: "The Coca-Cola Company", sector: "Consumer Staples", subIndustry: "Soft Drinks & Non-alcoholic Beverages", tier: 2 },
  { ticker: "PEP", name: "PepsiCo, Inc.", sector: "Consumer Staples", subIndustry: "Soft Drinks & Non-alcoholic Beverages", tier: 2 },
  { ticker: "PM", name: "Philip Morris International Inc.", sector: "Consumer Staples", subIndustry: "Tobacco", tier: 2 },
  { ticker: "MO", name: "Altria Group, Inc.", sector: "Consumer Staples", subIndustry: "Tobacco", tier: 3 },
  { ticker: "MDLZ", name: "Mondelez International, Inc.", sector: "Consumer Staples", subIndustry: "Packaged Foods & Meats", tier: 3 },
  { ticker: "CL", name: "Colgate-Palmolive Company", sector: "Consumer Staples", subIndustry: "Household Products", tier: 3 },
  { ticker: "KMB", name: "Kimberly-Clark Corporation", sector: "Consumer Staples", subIndustry: "Household Products", tier: 3 },
  { ticker: "TGT", name: "Target Corporation", sector: "Consumer Staples", subIndustry: "Consumer Staples Merchandise Retail", tier: 3 },
  { ticker: "SYY", name: "Sysco Corporation", sector: "Consumer Staples", subIndustry: "Food Distributors", tier: 4 },

  // --- Energy ---
  { ticker: "XOM", name: "Exxon Mobil Corporation", sector: "Energy", subIndustry: "Integrated Oil & Gas", tier: 1 },
  { ticker: "CVX", name: "Chevron Corporation", sector: "Energy", subIndustry: "Integrated Oil & Gas", tier: 1 },
  { ticker: "COP", name: "ConocoPhillips", sector: "Energy", subIndustry: "Oil & Gas Exploration & Production", tier: 2 },
  { ticker: "SLB", name: "Schlumberger Limited", sector: "Energy", subIndustry: "Oil & Gas Equipment & Services", tier: 3 },
  { ticker: "EOG", name: "EOG Resources, Inc.", sector: "Energy", subIndustry: "Oil & Gas Exploration & Production", tier: 3 },
  { ticker: "MPC", name: "Marathon Petroleum Corporation", sector: "Energy", subIndustry: "Oil & Gas Refining & Marketing", tier: 3 },
  { ticker: "PSX", name: "Phillips 66", sector: "Energy", subIndustry: "Oil & Gas Refining & Marketing", tier: 3 },
  { ticker: "WMB", name: "The Williams Companies, Inc.", sector: "Energy", subIndustry: "Oil & Gas Storage & Transportation", tier: 4 },

  // --- Utilities ---
  { ticker: "NEE", name: "NextEra Energy, Inc.", sector: "Utilities", subIndustry: "Electric Utilities", tier: 2 },
  { ticker: "SO", name: "The Southern Company", sector: "Utilities", subIndustry: "Electric Utilities", tier: 3 },
  { ticker: "DUK", name: "Duke Energy Corporation", sector: "Utilities", subIndustry: "Electric Utilities", tier: 3 },
  { ticker: "AEP", name: "American Electric Power Company", sector: "Utilities", subIndustry: "Electric Utilities", tier: 4 },
  { ticker: "D", name: "Dominion Energy, Inc.", sector: "Utilities", subIndustry: "Multi-Utilities", tier: 4 },
  { ticker: "EXC", name: "Exelon Corporation", sector: "Utilities", subIndustry: "Electric Utilities", tier: 4 },
  { ticker: "SRE", name: "Sempra", sector: "Utilities", subIndustry: "Multi-Utilities", tier: 4 },

  // --- Real Estate ---
  { ticker: "PLD", name: "Prologis, Inc.", sector: "Real Estate", subIndustry: "Industrial REITs", tier: 3 },
  { ticker: "AMT", name: "American Tower Corporation", sector: "Real Estate", subIndustry: "Telecom Tower REITs", tier: 3 },
  { ticker: "EQIX", name: "Equinix, Inc.", sector: "Real Estate", subIndustry: "Data Center REITs", tier: 3 },
  { ticker: "SPG", name: "Simon Property Group, Inc.", sector: "Real Estate", subIndustry: "Retail REITs", tier: 4 },
  { ticker: "O", name: "Realty Income Corporation", sector: "Real Estate", subIndustry: "Retail REITs", tier: 4 },
  { ticker: "PSA", name: "Public Storage", sector: "Real Estate", subIndustry: "Self-Storage REITs", tier: 4 },

  // --- Materials ---
  { ticker: "LIN", name: "Linde plc", sector: "Materials", subIndustry: "Industrial Gases", tier: 2 },
  { ticker: "SHW", name: "The Sherwin-Williams Company", sector: "Materials", subIndustry: "Specialty Chemicals", tier: 3 },
  { ticker: "APD", name: "Air Products and Chemicals, Inc.", sector: "Materials", subIndustry: "Industrial Gases", tier: 3 },
  { ticker: "ECL", name: "Ecolab Inc.", sector: "Materials", subIndustry: "Specialty Chemicals", tier: 3 },
  { ticker: "FCX", name: "Freeport-McMoRan Inc.", sector: "Materials", subIndustry: "Copper", tier: 4 },
  { ticker: "NEM", name: "Newmont Corporation", sector: "Materials", subIndustry: "Gold", tier: 4 },
];

// Candidates NOT currently in the index (used to populate the "shadow list" of
// eligibility candidates in the constituent-tracking module). Also synthetic seed data.
export const SHADOW_CANDIDATE_SEEDS: CompanySeed[] = [
  { ticker: "COIN", name: "Coinbase Global, Inc.", sector: "Financials", subIndustry: "Financial Exchanges & Data", tier: 3 },
  { ticker: "PLTR", name: "Palantir Technologies Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 3 },
  { ticker: "DASH", name: "DoorDash, Inc.", sector: "Consumer Discretionary", subIndustry: "Broadline Retail", tier: 3 },
  { ticker: "RBLX", name: "Roblox Corporation", sector: "Communication Services", subIndustry: "Interactive Home Entertainment", tier: 4 },
  { ticker: "SNOW", name: "Snowflake Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 4 },
  { ticker: "ARM", name: "Arm Holdings plc", sector: "Information Technology", subIndustry: "Semiconductors", tier: 3 },
  { ticker: "SMCI", name: "Super Micro Computer, Inc.", sector: "Information Technology", subIndustry: "Technology Hardware", tier: 4 },
  { ticker: "SHOP", name: "Shopify Inc.", sector: "Information Technology", subIndustry: "Application Software", tier: 3 },
  { ticker: "MSTR", name: "MicroStrategy Incorporated", sector: "Information Technology", subIndustry: "Application Software", tier: 4 },
  { ticker: "DUOL", name: "Duolingo, Inc.", sector: "Communication Services", subIndustry: "Interactive Media & Services", tier: 4 },
];
