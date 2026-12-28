import { type ReactNode } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { Surface, getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';

const CLOSE_SIZE = 44;
const SCRIM = getSemanticColors('dark')['scrim-default'];

/**
 * A bottom sheet for the phone live page (VW-1118). Titan's `Drawer` dims the whole screen;
 * this one leaves everything above `clearTop` bright, because the stop line (VW-1130) sits
 * there and must stay readable. A press up there still closes the sheet.
 */
export function PhoneSheet({
  title,
  isOpen,
  onClose,
  clearTop = 0,
  children,
}: {
  title: string;
  isOpen: boolean;
  onClose: () => void;
  /** Pixels from the top of the screen the scrim leaves alone. */
  clearTop?: number;
  children: ReactNode;
}) {
  if (!isOpen) return null;
  const closer = { onPress: onClose, focusable: false, tabIndex: -1, 'aria-hidden': true } as const;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} aria-label={title}>
      <Pressable {...closer} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
        <View
          testID="phone-sheet-scrim"
          style={{
            position: 'absolute',
            top: clearTop,
            left: 0,
            right: 0,
            bottom: 0,
            // Inline: react-native-web's own View background beats a `bg-*` class.
            backgroundColor: SCRIM,
          }}
        />
      </Pressable>
      <Surface
        elevation={4}
        rounded={false}
        testID="phone-sheet"
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '72%' }}
      >
        <SheetHeader title={title} onClose={onClose} />
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            paddingBottom: 'env(safe-area-inset-bottom)',
          }}
        >
          {children}
        </div>
      </Surface>
    </Modal>
  );
}

function SheetHeader({ title, onClose }: { title: string; onClose: () => void }) {
  const titleColor = useOnSurfaceColor('primary');
  const closeColor = useOnSurfaceColor('secondary');
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingLeft: 16,
        paddingRight: 8,
        paddingVertical: 8,
      }}
    >
      <Text
        role="heading"
        style={{
          color: titleColor,
          fontSize: 18,
          fontFamily: '"Space Grotesk", sans-serif',
          fontWeight: '700',
        }}
      >
        {title}
      </Text>
      <Pressable
        onPress={onClose}
        role="button"
        aria-label="Close"
        style={{
          width: CLOSE_SIZE,
          height: CLOSE_SIZE,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text style={{ color: closeColor, fontSize: 24 }}>×</Text>
      </Pressable>
    </View>
  );
}
