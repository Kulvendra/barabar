import { test } from "node:test";
import assert from "node:assert/strict";
import { guessCategory } from "../public/js/categorize.js";

const cases = {
  food: ["Dinner at Britto's", "Swiggy order", "chai and samosa", "Pizza", "Beers at Toit", "Lunch thali", "Starbucks", "Ice cream", "pizzas for everyone", "Zomato dinner"],
  groceries: ["Groceries", "BigBasket order", "milk and bread", "Sabzi", "Blinkit", "DMart monthly ration", "Kirana store", "Zepto"],
  transport: ["Uber to airport", "Ola cab", "Petrol", "Auto to station", "Metro card recharge top up metro", "Toll and parking", "Rapido", "FASTag recharge toll"],
  housing: ["House rent", "Rent for November", "Maid salary", "Society maintenance", "Plumber", "New sofa", "Security deposit"],
  utilities: ["Electricity bill", "WiFi", "Airtel recharge", "Gas cylinder", "Bijli bill", "Jio fiber", "Water bill"],
  entertainment: ["Movie tickets", "Netflix", "PVR", "Bowling night", "Concert passes", "Spotify subscription"],
  shopping: ["Amazon order", "Myntra", "Birthday gift", "New shoes", "Decathlon", "Flipkart"],
  travel: ["Flight to Goa", "Hotel booking", "Airbnb", "IRCTC train ticket", "Scuba diving", "Goa trip stay", "MakeMyTrip"],
  health: ["Medicines", "Doctor consultation", "Gym membership", "Apollo pharmacy", "Blood test", "PharmEasy"],
};

for (const [want, list] of Object.entries(cases)) {
  test(`recognises ${want}`, () => {
    for (const text of list) assert.equal(guessCategory(text), want, `"${text}"`);
  });
}

test("returns null when nothing is recognised", () => {
  for (const text of ["", " ", "x", "misc", "Rahul", "12345", "settle"]) assert.equal(guessCategory(text), null, `"${text}"`);
});

test("matches whole words only", () => {
  assert.equal(guessCategory("automatic"), null); // not "auto"
  assert.equal(guessCategory("barbell"), null); // not "bar"
  assert.equal(guessCategory("rental agreement stamp"), null); // not "rent"
});

test("a clearer word beats a vague one", () => {
  assert.equal(guessCategory("Restaurant bill"), "food");
  assert.equal(guessCategory("Hotel bill"), "travel");
  assert.equal(guessCategory("Hospital bill"), "health");
  assert.equal(guessCategory("Uber ride to the movie"), "transport");
});

test("ignores case, accents and punctuation", () => {
  assert.equal(guessCategory("CAFÉ!!"), "food");
  assert.equal(guessCategory("  uber…  "), "transport");
});
