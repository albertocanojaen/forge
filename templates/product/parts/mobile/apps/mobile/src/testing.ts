// The script "test" loads this file first. A test then shows the app in a page inside Node, with
// the web version of React Native, so it needs no phone and no emulator.
import "global-jsdom/register";
import { registerHooks } from "node:module";

registerHooks({
  resolve: (name, context, next) =>
    next(name === "react-native" ? "react-native-web" : name, context),
});
