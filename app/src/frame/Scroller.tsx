import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { ScrollView, View, type ViewStyle } from 'react-native';

interface Scrolling {
  content: RefObject<ComponentRef<typeof View> | null>;
  to: (y: number) => void;
}
const ScrollingContext = createContext<Scrolling | null>(null);

/** Content that scrolls by itself. `OpenHere` inside it can bring one child to the top. */
export function Scroller({ style, children }: { style: ViewStyle; children: ReactNode }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const content = useRef<ComponentRef<typeof View>>(null);
  const scrolling = useRef<Scrolling>({
    content,
    to: (y) => scroll.current?.scrollTo({ y, animated: false }),
  });
  return (
    <ScrollingContext.Provider value={scrolling.current}>
      <ScrollView ref={scroll} style={{ flex: 1 }}>
        <View ref={content} style={style}>
          {children}
        </View>
      </ScrollView>
    </ScrollingContext.Provider>
  );
}

/** Brings its child to the top of its page or column each time `isOn` turns true. */
export function OpenHere({ isOn, children }: { isOn: boolean; children: ReactNode }) {
  const scrolling = useContext(ScrollingContext);
  const child = useRef<ComponentRef<typeof View>>(null);
  const isWaiting = useRef(isOn);
  const open = useCallback((): void => {
    const content = scrolling?.content.current;
    if (!isWaiting.current || !content) return;
    child.current?.measureLayout(content, (_x, y) => {
      isWaiting.current = false;
      scrolling?.to(y);
    });
  }, [scrolling]);
  useEffect(() => {
    isWaiting.current = isOn;
    if (isOn) open();
  }, [isOn, open]);
  return (
    <View ref={child} onLayout={open}>
      {children}
    </View>
  );
}
