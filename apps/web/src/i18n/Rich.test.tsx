// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { i18n, type TextKey } from '.';
import { Rich } from './Rich';

const key = (name: string) => `rich.${name}` as TextKey;

beforeAll(() => {
  i18n.addResourceBundle(
    'en',
    'translation',
    {
      rich: {
        who: '<who/> joined with the code',
        twice: '<who/> sent <what/>',
        size: 'Up to <size/> with a <login>free login</login>',
        many_one: '<who/> sent one item',
        many_other: '<who/> sent {{count}} items',
      },
    },
    true,
  );
});
afterEach(cleanup);

test('puts a name in its place, as it is given', () => {
  const { container } = render(
    <Rich text={key('who')} names={{ who: <b>Kiwi</b> }} />,
  );
  expect(container.innerHTML).toBe('<b>Kiwi</b> joined with the code');
});

// Names come from other people's devices.
test.each(['<b>x</b>', '<what/>', '{{count}}', '$t(header.home)', '&lt;'])(
  'never reads a name: %s',
  (name) => {
    const { container } = render(
      <Rich
        text={key('twice')}
        names={{ who: name, what: 'text' }}
        count={2}
      />,
    );
    expect(container.textContent).toBe(`${name} sent text`);
    expect(container.querySelector('b')).toBeNull();
  },
);

test('puts translated words in an element of the page', async () => {
  const onClick = vi.fn();
  const { getByRole, container } = render(
    <Rich
      text={key('size')}
      names={{ size: <b>10 MB</b> }}
      tags={{ login: <button type="button" onClick={onClick} /> }}
    />,
  );
  expect(container.textContent).toBe('Up to 10 MB with a free login');
  getByRole('button', { name: 'free login' }).click();
  expect(onClick).toHaveBeenCalledOnce();
});

test('counts', () => {
  const sent = (count: number) =>
    render(<Rich text={key('many')} names={{ who: 'Kiwi' }} count={count} />)
      .container.textContent;
  expect(sent(1)).toBe('Kiwi sent one item');
  expect(sent(3)).toBe('Kiwi sent 3 items');
});
