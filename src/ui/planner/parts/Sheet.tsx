import { type ReactElement, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { Drawer, DrawerBody, primitiveBreakpoints } from '@titan-design/react-ui';

interface SheetProps {
  title: string;
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** titan's Drawer: from the bottom on a phone, from the side on an iPad so the plan stays in view. */
export function Sheet({ title, isOpen, onClose, children }: SheetProps): ReactElement | null {
  const isPhone = useWindowDimensions().width < primitiveBreakpoints.sm;
  if (!isOpen) return null;
  return (
    <Drawer
      isOpen
      onClose={onClose}
      placement={isPhone ? 'bottom' : 'right'}
      size={isPhone ? 'xl' : 'lg'}
      title={title}
    >
      {/* Keyed, so a sheet that turns to something else starts at its top. */}
      <DrawerBody key={title} scrollable>
        <View style={{ gap: 18, paddingBottom: 24 }}>{children}</View>
      </DrawerBody>
    </Drawer>
  );
}
