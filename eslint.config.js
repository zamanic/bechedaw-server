import js from "@eslint/js";
import importPlugin from "eslint-plugin-import";
import globals from "globals";

export default [
  {
    ignores: ["node_modules/**"],
  },

  js.configs.recommended,

  importPlugin.flatConfigs.recommended,

  {
    files: ["**/*.js"],

    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: globals.node,
    },

    rules: {
      // ভুল import path ধরবে
      "import/no-unresolved": [
        "error",
        {
          ignore: ["^dotenv/config$"],
        },
      ],

      // ভুল named import ধরবে
      "import/named": "error",

      // কোনো variable declare/import না করে ব্যবহার করলে ধরবে
      "no-undef": "error",

      // ব্যবহার না করা variable বা import ধরবে
      "no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
        },
      ],
    },
  },
];
