// The app's entry: the push-clear background task first (a silent push may start the app with no screen),
// then expo-router.
import { defineClearTask } from "./src/ui/push-clear";

defineClearTask();

// eslint-disable-next-line import/first
import "expo-router/entry";
