import { ChevronLeftIcon, getSemanticColors, Surface } from '@titan-design/react-ui';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { Words } from '../../../src/ui/planner/parts/Words';
import { useBack } from './navigation';
import { Scroller } from './Scroller';
import { useFrameSize } from './sizes';

const t = getSemanticColors('dark');
const TAP = 44;

interface ScreenProps {
  title: string;
  sub?: string;
  /** Beside the title. */
  action?: ReactNode;
  /** Stays at the bottom while the page scrolls. */
  footer?: ReactNode;
  /** Where Back goes, when that is not simply one step up. `null`: no Back. */
  onBack?: (() => void) | null;
  children?: ReactNode;
}

/** The page under the top bar: title, way back, `top` that stays, then content that scrolls. */
export function Screen({ footer, top, children, ...head }: ScreenProps & { top?: ReactNode }) {
  const pad = usePad();
  return (
    <Page head={head} footer={footer}>
      <Above>{top}</Above>
      <Scroller style={{ paddingHorizontal: pad, paddingBottom: pad, gap: 14 }}>
        {children}
      </Scroller>
    </Page>
  );
}

interface ListAndDetailProps extends Omit<ScreenProps, 'children'> {
  /** Across both columns, such as the year bar. */
  top?: ReactNode;
  /** Stays above the list while it scrolls. On an iPhone it scrolls with it. */
  listTop?: ReactNode;
  list: ReactNode;
  detail: ReactNode;
  /** An iPhone shows one at a time: the detail once something is open. */
  isOpen: boolean;
  /** On an iPad. The detail takes the rest. */
  listWidth: { wide: number; tall: number };
}

/** An iPad keeps the list beside the thing that is open. An iPhone goes one step deeper. */
export function ListAndDetail(props: ListAndDetailProps) {
  const { top, listTop, list, detail, isOpen, listWidth, footer, ...head } = props;
  const size = useFrameSize();
  if (size === 'phone') {
    return (
      <Screen {...head} footer={footer}>
        {!isOpen && top}
        {!isOpen && listTop}
        {isOpen ? detail : list}
      </Screen>
    );
  }
  return (
    <Page head={head} footer={footer}>
      <Above>{top}</Above>
      <View style={{ flex: 1, flexDirection: 'row', minHeight: 0 }}>
        <Column top={listTop} style={{ width: listWidth[size] }}>
          {list}
        </Column>
        <Column style={{ flex: 1, borderLeftWidth: 1, borderColor: t['hairline-default'] }}>
          {detail}
        </Column>
      </View>
    </Page>
  );
}

/** What does not scroll, above what does. */
function Above({ children }: { children: ReactNode }) {
  const pad = usePad();
  if (children === undefined || children === null) return null;
  return <View style={{ paddingHorizontal: pad, paddingBottom: 12 }}>{children}</View>;
}

function Column(props: { style: object; top?: ReactNode; children: ReactNode }) {
  const { style, top, children } = props;
  const hasTop = top !== undefined && top !== null;
  return (
    <View style={{ minWidth: 0, ...style }}>
      {hasTop && <View style={{ paddingHorizontal: 20, paddingVertical: 8 }}>{top}</View>}
      <Scroller style={{ padding: 20, paddingTop: 8, gap: 14 }}>{children}</Scroller>
    </View>
  );
}

const usePad = (): number => (useFrameSize() === 'phone' ? 16 : 20);

function Page(props: {
  head: Omit<ScreenProps, 'footer'>;
  footer: ReactNode;
  children: ReactNode;
}) {
  const { head, footer, children } = props;
  const pad = usePad();
  return (
    <Surface level="base" style={{ flex: 1, minHeight: 0 }}>
      <Head {...head} />
      {children}
      {footer !== undefined && footer !== null && (
        <View
          style={{
            ...{ paddingHorizontal: pad, paddingVertical: 12, gap: 8 },
            ...{ borderTopWidth: 1, borderColor: t['hairline-default'] },
          }}
        >
          {footer}
        </View>
      )}
    </Surface>
  );
}

function Head({ title, sub, action, onBack }: Omit<ScreenProps, 'footer' | 'children'>) {
  const up = useBack();
  const back = onBack === undefined ? up : onBack;
  const isPhone = useFrameSize() === 'phone';
  const pad = usePad();
  return (
    <View
      style={{
        ...{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
        ...{ paddingHorizontal: pad, paddingTop: isPhone ? 12 : 16, paddingBottom: 10 },
      }}
    >
      {back !== null && <BackButton onPress={back} />}
      <View style={{ flex: 1, minWidth: 160 }} accessible accessibilityRole="header">
        <Words isTitle size={isPhone ? 25 : 30}>
          {title}
        </Words>
        {sub !== undefined && (
          <Words isDim size={isPhone ? 16 : 18}>
            {sub}
          </Words>
        )}
      </View>
      {action}
    </View>
  );
}

function BackButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Back"
      style={{
        ...{ width: TAP, height: TAP, marginLeft: -12 },
        ...{ alignItems: 'center', justifyContent: 'center' },
      }}
    >
      <ChevronLeftIcon size={26} color={t['text-secondary']} />
    </Pressable>
  );
}
