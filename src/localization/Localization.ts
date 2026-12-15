import * as i18next from "i18next";
import * as React from "react";
import { initReactI18next, useTranslation } from "react-i18next";
import messagesEnglish from "../localization/en/messages.json";
import settingsEnglish from "../localization/en/settings.json";
import uiEnglish from "../localization/en/ui.json";
import messagesFinnish from "../localization/fi/messages.json";
import settingsFinnish from "../localization/fi/settings.json";
import uiFinnish from "../localization/fi/ui.json";
import { isTranslatable } from "../utilities/app/TranslatedError";

const localizationResources = {
    en: {
        ui: uiEnglish,
        messages: messagesEnglish,
        settings: settingsEnglish,
    },
    fi: {
        ui: uiFinnish,
        messages: messagesFinnish,
        settings: settingsFinnish,
    },
};

export type Locales = keyof typeof localizationResources;
export type LocalizationResources = keyof (typeof localizationResources)[Locales];
export type LocalizationNames = keyof typeof uiEnglish | keyof typeof messagesEnglish | keyof typeof settingsEnglish;
const resourceArray = Object.keys(localizationResources["en"]);

const defaultLanguage: Locales = "en";
const fallbackLng: Locales = "en";

void i18next.use(initReactI18next).init({
    resources: localizationResources,
    lng: defaultLanguage,
    fallbackLng: fallbackLng,
});

/**
 * A localization function returned by the {@link useLocalize} hook.
 * @param {string} entryName The localization key.
 * @param {string?} defaultValue A default value if a localization key is not found.
 * @param {object?} params The interpolation parameters for the localization function. E.g. `{ interpolationName: interpolationValue }`.
 * @param {boolean?} escapeValue A value indicating whether the special characters should be escaped with interpolation. The default value is `true`.
 */
export type LocalizeFunction = (
    entryName: LocalizationNames,
    defaultValue?: string,
    params?: unknown,
    escapeValue?: boolean
) => string;

export const useTranslate = () => {
    const { t, i18n } = useTranslation(resourceArray);

    const translate: LocalizeFunction = React.useMemo(() => {
        return (name: LocalizationNames, fallbackValue?: string, params?: unknown, escapeValue?: boolean): string => {
            const options = { interpolation: { escapeValue: escapeValue === undefined ? true : escapeValue } };
            const paramsNew = { ...(params as object), ...options };
            return t(name, { ns: resourceArray, defaultValue: fallbackValue ?? name, ...paramsNew });
        };
    }, [t]);

    /** Changes the language; an empty or unknown one is the language of the system. */
    const setLocale = React.useCallback(
        async (setting: string) => {
            const locale = resolveLocale(setting);
            document.documentElement.lang = locale;
            await i18n.changeLanguage(locale);
        },
        [i18n]
    );

    return { translate, i18n, setLocale };
};

const isLocale = (value: string): value is Locales => value === "en" || value === "fi";

/**
 * The first of the user's languages that the program has, or English. The WebView gives the languages of the system:
 * the display language on Windows and the preferred languages on macOS and Linux.
 */
export const systemLocale = (): Locales => {
    const languages = navigator.languages?.length > 0 ? navigator.languages : [navigator.language];
    return languages.map(language => language.toLowerCase().split("-")[0]).find(isLocale) ?? defaultLanguage;
};

/** The language of a setting: the setting's own, or for an empty one the language of the system. */
export const resolveLocale = (setting: string): Locales => (isLocale(setting) ? setting : systemLocale());

/** A language the user can choose, with its name in itself; an empty code follows the system. */
export type LocaleCodeName = {
    code: Locales | "";
    name: string;
};

/** The languages of the program, named in their own language so that anyone can find theirs. */
export const currentLocales: LocaleCodeName[] = [
    { code: "fi", name: "Suomi" },
    { code: "en", name: "English" },
];

export * as i18next from "i18next";

/**
 * The text of an error in the user's language. Errors with a message of `messages.json`, from Rust or from a
 * {@link TranslatedError}, are translated; others are shown as they are, because they come from the system, which uses
 * the user's language, or shouldn't happen.
 */
export const errorText = (error: unknown, translate: LocalizeFunction): string => {
    if (isTranslatable(error)) {
        return translate(error.key as LocalizationNames, error.message, error.params, false);
    }
    if (error instanceof Error) {
        return error.message;
    }
    if (typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string") {
        return (error as { message: string }).message;
    }
    return String(error);
};
