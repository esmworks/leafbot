import {
  arrivingCount,
  arrivingSize,
  GAP_MS,
  MASCOT_COLOR,
  pickRunners,
  RUN_MS,
  type Runner,
} from '@leafbot/app/src/lib/arriving';
import { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { ObjectAvatar } from '@/components/ObjectAvatar';
import { useColors } from '@/lib/theme';

/** The page's side padding, in all. */
const PADDING = 32;

/**
 * The run of one bot, as the web app draws it: in from the left, slowing down; three hops while it is
 * still fast, leaning into the run; then it brakes, squashes on landing and stands up.
 */
const STEPS = [0, 0.09, 0.18, 0.28, 0.38, 0.5, 0.62, 0.76, 0.88, 1];
const HOP = [0, -0.22, 0, -0.17, 0, -0.11, 0, 0, -0.05, 0];
const LEAN = ['10deg', '10deg', '10deg', '8deg', '8deg', '5deg', '3deg', '-6deg', '1deg', '0deg'];
const WIDEN = [1, 1, 1, 1, 1, 1, 1, 1.08, 0.97, 1];
const HEIGHTEN = [1, 1, 1, 1, 1, 1, 1, 0.9, 1.04, 1];
const ARRIVE = Easing.bezier(0.22, 0.75, 0.32, 1);
/** The name comes up as they arrive. */
const SIGN_DELAY = 250;
const SIGN_MS = 600;

/**
 * One scene for every waiting screen of a launch. Opening the server moves from one waiting screen to
 * another; the bots that set off on the first keep running on the next rather than starting over.
 */
let scene: { row: Runner[]; startedAt: number } | null = null;
let shown = 0;

/** Where a step of `duration` that sets off at `delay` stands now: the value to start from, and what is left. */
function resume(delay: number, duration: number, elapsed: number) {
  const wait = delay - elapsed;
  if (wait >= 0) return { from: 0, delay: wait, duration };
  const from = Math.min(1, -wait / duration);
  return { from, delay: 0, duration: duration * (1 - from) };
}

/**
 * While the phone opens the server: the bots run in from the left and stop side by side in the
 * middle, under the name with the app's round green bot as its "o". Any bots, picked at random, so
 * nothing has to be read before they set off; as many as stay large enough to read across the phone.
 * Once there they breathe and blink. With Reduce Motion they are simply there. They say nothing:
 * what the phone is waiting for is told only to a screen reader.
 */
export function ArrivingBots({ text }: { text: string }) {
  const c = useColors();
  const { width } = useWindowDimensions();
  const [{ row, startedAt }] = useState(() => {
    scene ??= { row: pickRunners(arrivingCount(width, PADDING)), startedAt: Date.now() };
    return scene;
  });
  const size = arrivingSize(row.length, width, PADDING);
  const font = Math.round(size * 1.1);

  const [runs] = useState(() => row.map(() => new Animated.Value(0)));
  const [sign] = useState(() => new Animated.Value(0));

  useEffect(() => {
    shown++;
    return () => {
      shown--;
      // Another waiting screen takes over in the same step; only once none did does the scene end.
      setTimeout(() => {
        if (shown === 0) scene = null;
      }, 0);
    };
  }, []);

  useEffect(() => {
    let live = true;
    let animation: Animated.CompositeAnimation | null = null;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (!live) return;
      const elapsed = Date.now() - startedAt;
      const steps = [
        ...runs.map((value, i) => ({ value, ...resume((row.length - 1 - i) * GAP_MS, RUN_MS, elapsed) })),
        { value: sign, ...resume(SIGN_DELAY, SIGN_MS, elapsed) },
      ];
      if (reduce) {
        for (const step of steps) step.value.setValue(1);
        return;
      }
      animation = Animated.parallel(
        steps.map(({ value, from, delay, duration }) => {
          value.setValue(from);
          // Linear here: each picture eases on its own, so a run picked up halfway carries on smoothly.
          return Animated.timing(value, {
            toValue: 1,
            delay,
            duration,
            easing: Easing.linear,
            useNativeDriver: true,
          });
        }),
      );
      animation.start();
    });
    return () => {
      live = false;
      animation?.stop();
    };
  }, [runs, sign, row.length, startedAt]);

  return (
    <View
      style={[styles.page, { gap: Math.round(size * 0.7) }]}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={text}
      accessibilityLiveRegion="polite"
    >
      <Animated.View
        style={[
          styles.wordmark,
          {
            opacity: sign,
            transform: [
              {
                translateY: sign.interpolate({
                  inputRange: [0, 1],
                  outputRange: [8, 0],
                  easing: Easing.out(Easing.quad),
                }),
              },
            ],
          },
        ]}
      >
        <Text
          style={[styles.word, { color: c.foreground, fontSize: font, letterSpacing: -0.025 * font }]}
          allowFontScaling={false}
        >
          Leaf B
        </Text>
        <View
          style={{
            marginLeft: -0.06 * font,
            marginRight: -0.07 * font,
            transform: [{ translateY: 0.1 * font }],
          }}
        >
          <ObjectAvatar id="circle" color={MASCOT_COLOR} size={Math.round(font * 0.7)} motion="always" />
        </View>
        <Text style={[styles.word, { color: c.foreground, fontSize: font }]} allowFontScaling={false}>
          t
        </Text>
      </Animated.View>
      <View style={[styles.row, { gap: Math.round(size / 4), minHeight: size }]}>
        {row.map((bot, i) => {
          const run = runs[i]!;
          const at = (output: number[] | string[]) =>
            run.interpolate({ inputRange: STEPS, outputRange: output as number[] });
          return (
            <Animated.View
              key={bot.id}
              style={{
                transformOrigin: 'bottom',
                transform: [
                  {
                    translateX: run.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-width, 0],
                      easing: ARRIVE,
                    }),
                  },
                  { translateY: at(HOP.map((h) => h * size)) },
                  { rotate: at(LEAN) },
                  { scaleX: at(WIDEN) },
                  { scaleY: at(HEIGHTEN) },
                ],
              }}
            >
              <ObjectAvatar
                id={bot.avatar.slice('object:'.length)}
                color={bot.color}
                size={size}
                motion="always"
              />
            </Animated.View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  wordmark: { flexDirection: 'row', alignItems: 'baseline' },
  word: { fontWeight: '800' },
  row: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center' },
});
