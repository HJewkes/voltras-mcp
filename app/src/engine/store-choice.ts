/** Development only: a made-up year in place of the phone's own store, and no engine. */
export const isMadeUp = (): boolean => __DEV__ && process.env.EXPO_PUBLIC_STORE === 'made-up';
