import { render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@titan-design/react-ui/theme';
import { Dimensions, Text } from 'react-native';
import { NavigationProvider } from '../../src/frame/navigation';
import { ListAndDetail } from '../../src/frame/Screen';

async function drawAt(width: number, isOpen: boolean) {
  const size = { width, height: 900, scale: 2, fontScale: 1 };
  jest.spyOn(Dimensions, 'get').mockReturnValue(size);
  await render(
    <ThemeProvider>
      <NavigationProvider>
        <ListAndDetail
          title="Program"
          isOpen={isOpen}
          listWidth={{ wide: 500, tall: 290 }}
          list={<Text>the list</Text>}
          detail={<Text>the detail</Text>}
        />
      </NavigationProvider>
    </ThemeProvider>,
  );
}

test.each([834, 1194])('an iPad %i wide shows the list beside the detail', async (width) => {
  await drawAt(width, true);

  expect(screen.getByText('the list')).toBeOnTheScreen();
  expect(screen.getByText('the detail')).toBeOnTheScreen();
});

test('an iPhone shows the list, and then the detail in its place', async () => {
  await drawAt(393, false);
  expect(screen.getByText('the list')).toBeOnTheScreen();
  expect(screen.queryByText('the detail')).toBeNull();

  await drawAt(393, true);
  expect(screen.getByText('the detail')).toBeOnTheScreen();
  expect(screen.queryByText('the list')).toBeNull();
});
