import { test as base, type BrowserContext } from '@playwright/test';
import { Person } from './person';

/*
 * The smoke tests' `test`: Playwright's, plus `people(n)`, which opens n
 * people on the home page, each in a browser context of their own (a new
 * anonymous device). Their contexts close after the test.
 */

/** `people(n)`: exactly n people, so they destructure without checks. */
export interface People {
  (n: 1): Promise<[Person]>;
  (n: 2): Promise<[Person, Person]>;
  (n: 3): Promise<[Person, Person, Person]>;
  (n: 4): Promise<[Person, Person, Person, Person]>;
}

export interface SmokeFixtures {
  people: People;
}

export const test = base.extend<SmokeFixtures>({
  people: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    const people = async (n: number): Promise<Person[]> => {
      const opened = await Promise.all(
        Array.from({ length: n }, async () => {
          const context = await browser.newContext();
          contexts.push(context);
          const person = new Person(context, await context.newPage());
          await person.open();
          return person;
        }),
      );
      return opened;
    };
    await use(people as People);
    await Promise.all(contexts.map((c) => c.close()));
  },
});
