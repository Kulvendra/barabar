// Guess an expense's category from its description. Pure function, no DOM, covered by tests.
//
// Each category has a list of words and short phrases, with everyday Indian usage in mind
// (Swiggy, kirana, FASTag, bijli…). The category with the most matches wins; a brand or
// phrase counts for more than a single common word.

const WORDS = {
  food: [
    "food", "dinner", "lunch", "breakfast", "brunch", "meal", "meals", "snack", "snacks", "nashta", "khana", "tiffin",
    "restaurant", "resto", "cafe", "café", "dhaba", "canteen", "mess", "bakery", "buffet", "takeaway", "takeout",
    "coffee", "chai", "tea", "juice", "lassi", "shake", "smoothie", "drinks", "drink", "beer", "wine", "whisky", "whiskey",
    "vodka", "rum", "cocktail", "cocktails", "bar", "pub", "brewery", "daaru", "booze",
    "pizza", "burger", "biryani", "dosa", "idli", "thali", "momos", "momo", "sandwich", "pasta", "noodles", "maggi",
    "paratha", "samosa", "chaat", "kebab", "kebabs", "tandoori", "paneer", "chicken", "mutton", "fish", "sushi", "shawarma",
    "rolls", "wrap", "fries", "dessert", "desserts", "cake", "pastry", "sweets", "mithai", "icecream", "ice cream", "kulfi",
    "swiggy", "zomato", "dominos", "domino's", "mcdonalds", "mcdonald's", "kfc", "starbucks", "subway", "haldiram",
    "haldirams", "barbeque nation", "chaayos", "ccd", "pizza hut", "burger king", "eatsure", "magicpin",
  ],
  groceries: [
    "grocery", "groceries", "kirana", "ration", "rashan", "supermarket", "provisions", "vegetables", "veggies", "sabzi", "sabji",
    "fruits", "fruit", "milk", "doodh", "curd", "dahi", "eggs", "egg", "bread", "butter", "ghee", "atta", "flour", "rice",
    "chawal", "dal", "daal", "pulses", "oil", "sugar", "salt", "masala", "spices", "onion", "onions", "potato", "potatoes",
    "tomato", "tomatoes", "detergent", "soap", "shampoo", "toothpaste", "toiletries", "tissue", "water can", "water cans",
    "bigbasket", "big basket", "blinkit", "zepto", "instamart", "dmart", "d-mart", "jiomart", "reliance fresh", "more supermarket",
    "nature's basket", "country delight", "milkbasket", "dunzo", "grofers", "spencer's", "spencers",
  ],
  transport: [
    "uber", "ola", "rapido", "cab", "cabs", "taxi", "auto", "autorickshaw", "rickshaw", "ride", "rides", "blusmart", "indrive",
    "namma yatri", "petrol", "diesel", "fuel", "cng", "ev charging", "charging station", "metro", "bus", "local train",
    "toll", "tolls", "fastag", "parking", "challan", "car wash", "car service", "bike service", "puncture", "tyre", "tyres",
    "bike rental", "scooter rental", "scooty", "car rental", "zoomcar", "bounce", "yulu", "vogo", "self drive", "driver",
    "commute", "conveyance", "tempo", "porter",
  ],
  housing: [
    "rent", "house rent", "room rent", "flat rent", "pg", "hostel fee", "deposit", "security deposit", "brokerage", "broker",
    "maintenance", "society", "society charges", "maid", "cook", "househelp", "house help", "bai", "cleaning", "cleaner",
    "deep cleaning", "pest control", "plumber", "electrician", "carpenter", "painter", "painting", "repair", "repairs",
    "furniture", "mattress", "sofa", "bed", "curtains", "appliance", "appliances", "fridge", "washing machine", "ac service",
    "urban company", "urbanclap", "nobroker", "packers", "movers", "shifting", "home loan", "emi",
  ],
  utilities: [
    "electricity", "electric bill", "bijli", "light bill", "power bill", "wifi", "wi-fi", "internet", "broadband", "fiber",
    "fibre", "recharge", "mobile bill", "phone bill", "postpaid", "prepaid", "data pack", "gas", "gas bill", "cylinder", "lpg",
    "piped gas", "water bill", "water tanker", "tanker", "dth", "cable", "tata sky", "tata play", "dish tv", "jio", "airtel",
    "vi", "vodafone", "bsnl", "act fibernet", "hathway", "bescom", "tneb", "adani electricity", "tata power", "mahanagar gas",
    "indane", "hp gas", "bharat gas", "bill", "bills", "utility", "utilities",
  ],
  entertainment: [
    "movie", "movies", "cinema", "film", "pvr", "inox", "cinepolis", "bookmyshow", "netflix", "prime video", "hotstar",
    "disney", "jiocinema", "sonyliv", "zee5", "spotify", "youtube premium", "gaana", "subscription", "concert", "gig", "show",
    "standup", "stand-up", "comedy", "play", "theatre", "theater", "party", "club", "clubbing", "nightclub", "dj", "karaoke",
    "bowling", "gaming", "game", "games", "arcade", "playstation", "xbox", "steam", "escape room", "go karting", "paintball",
    "amusement park", "water park", "wonderla", "imagica", "match", "ipl", "cricket tickets", "event", "festival", "fest",
  ],
  shopping: [
    "shopping", "amazon", "flipkart", "myntra", "ajio", "meesho", "nykaa", "tata cliq", "snapdeal", "decathlon", "ikea",
    "croma", "reliance digital", "lifestyle", "westside", "zara", "h&m", "uniqlo", "mall", "clothes", "clothing", "shirt",
    "tshirt", "t-shirt", "jeans", "dress", "kurta", "saree", "shoes", "sneakers", "sandals", "bag", "watch", "sunglasses",
    "jewellery", "jewelry", "gift", "gifts", "present", "electronics", "phone", "laptop", "headphones", "earphones", "charger",
    "cosmetics", "makeup", "perfume", "decor", "utensils", "cookware", "stationery", "books", "book", "toys",
  ],
  travel: [
    "flight", "flights", "airfare", "air ticket", "indigo", "air india", "vistara", "akasa", "spicejet", "airport",
    "hotel", "hotels", "resort", "homestay", "airbnb", "oyo", "hostel", "zostel", "villa", "stay", "lodge", "guest house",
    "train", "train ticket", "irctc", "tatkal", "railway", "volvo", "bus ticket", "redbus", "ferry", "cruise", "houseboat",
    "trip", "tour", "travel", "vacation", "holiday", "trek", "trekking", "camping", "safari", "sightseeing", "guide",
    "entry fee", "entry ticket", "visa", "passport", "forex", "travel insurance", "luggage", "makemytrip", "goibibo",
    "cleartrip", "ixigo", "easemytrip", "yatra", "booking.com", "agoda", "scuba", "paragliding", "rafting", "jeep", "cable car",
  ],
  health: [
    "medicine", "medicines", "meds", "pharmacy", "chemist", "medical", "doctor", "consultation", "hospital", "clinic",
    "dentist", "dental", "physio", "physiotherapy", "therapy", "checkup", "check-up", "blood test", "lab test", "scan", "x-ray",
    "xray", "mri", "vaccine", "vaccination", "injection", "surgery", "ambulance", "health insurance", "gym", "fitness",
    "yoga", "protein", "supplements", "vitamins", "spectacles", "glasses", "lenses", "apollo", "1mg", "pharmeasy", "netmeds",
    "medplus", "practo", "cult", "cultfit", "cure.fit", "healthkart", "first aid", "bandage", "sanitizer", "mask", "masks",
  ],
};

// Words that mean something else next to a clearer word, so they count for less.
const WEAK = new Set(["bill", "bills", "bar", "show", "play", "game", "games", "match", "ride", "rides", "stay", "auto", "book", "books",
  "phone", "watch", "bag", "gas", "oil", "fish", "tea", "cook", "bed", "rent", "trip", "travel", "driver", "guide", "event", "club", "hostel", "vi", "pg", "emi"]);

const normalize = (s) => ` ${String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9&.'+-]+/g, " ")
  // Dots, dashes and apostrophes only count inside a word ("d-mart", "domino's"), not around it.
  .replace(/(^|\s)[&.'+-]+|[&.'+-]+(?=\s|$)/g, "$1")
  .replace(/\s+/g, " ").trim()} `;

// Built once: every phrase padded with spaces, so "auto" never matches inside "automatic".
const INDEX = Object.entries(WORDS).map(([id, list]) => ({
  id,
  terms: list.map((w) => ({ text: ` ${w} `, weight: w.includes(" ") ? 3 : WEAK.has(w) ? 1 : 2 })),
}));

/**
 * The most likely category id for a description, or null when nothing in it is recognised.
 * A plural or possessive is tried in its plain form too ("pizzas" → "pizza").
 */
export function guessCategory(description) {
  const text = normalize(description);
  if (text.trim().length < 2) return null;
  const loose = text.replace(/(\w{3,})(?:'s|s) /g, "$1 ");
  let best = null;
  let bestScore = 0;
  for (const { id, terms } of INDEX) {
    let score = 0;
    for (const t of terms) if (text.includes(t.text) || loose.includes(t.text)) score += t.weight;
    if (score > bestScore) { best = id; bestScore = score; }
  }
  return best;
}
