import { expect, test } from './fixture';

test('cold authenticated Explorer opens the Library at 2×', async ({ owner }) => {
    const library = await owner.openLibrary();
    await expect(library.getByTestId('library-create-btn')).toBeEnabled();
    await owner.capture('library-cold', library);
});
