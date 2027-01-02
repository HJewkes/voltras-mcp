import { type ReactElement, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { Drawer, DrawerBody, DrawerFooter, primitiveBreakpoints } from '@titan-design/react-ui';

/** titan's tallest drawer from the bottom is too low for a list with a button under it. */
const TALL_ON_PHONE = '75%';

interface SheetProps {
  title: string;
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Stays in view under a long list. A sheet with one is taller on a phone. */
  footer?: ReactNode;
}

/** titan's Drawer: from the bottom on a phone, from the side on an iPad so the plan stays in view. */
export function Sheet({
  title,
  isOpen,
  onClose,
  children,
  footer,
}: SheetProps): ReactElement | null {
  const isPhone = useWindowDimensions().width < primitiveBreakpoints.sm;
  if (!isOpen) return null;
  return (
    <Drawer
      isOpen
      onClose={onClose}
      placement={isPhone ? 'bottom' : 'right'}
      size={isPhone ? 'xl' : 'lg'}
      title={title}
      style={isPhone && footer !== undefined ? { height: TALL_ON_PHONE } : undefined}
    >
      {/* Keyed, so a sheet that turns to something else starts at its top. */}
      <DrawerBody key={title} scrollable>
        <View style={{ gap: 18, paddingBottom: 24 }}>{children}</View>
      </DrawerBody>
      {footer !== undefined && (
        <DrawerFooter>
          <View style={{ flex: 1 }}>{footer}</View>
        </DrawerFooter>
      )}
    </Drawer>
  );
}
