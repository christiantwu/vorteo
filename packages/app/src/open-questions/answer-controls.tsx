import {
  isAllowedQuestionAnswerImageMime,
  QUESTION_ANSWER_MAX_ATTACHMENT_BYTES,
  QUESTION_ANSWER_MAX_ATTACHMENTS,
  questionAllowsOther,
  questionOptions,
  type AgentQuestion,
  type QuestionOption,
} from "@getpaseo/protocol/agent-questions";
import { Check, Image as ImageIcon, Sparkles, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  deleteAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
} from "@/attachments/service";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import type { AttachmentMetadata } from "@/attachments/types";
import { normalizeNativePastedImages, type NativePastedFile } from "@/composer/native-pasted-image";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { LinkedText } from "@/components/ui/linked-text";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { isNative, isWeb } from "@/constants/platform";
import type { ForgeShorthand } from "@/git/forge-shorthand";
import { useReportActionError } from "@/hooks/use-action-error";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import { usePreviewsHttpBase } from "@/previews/use-previews";
import { useSessionStore } from "@/stores/session-store";
import { hoverStyle } from "@/styles/hover";
import { useIsOnSidebarSurface } from "@/styles/surface-backdrop";
import type { Theme } from "@/styles/theme";
import { useVortonTouch } from "@/vorton-touch";
import { QuestionAnswerMediaInput } from "./answer-media-input";
import { DraftAnswerMediaStrip } from "./answer-media-strip";
import { EVERY_CARD, questionDraftKey, useQuestionDraft } from "./drafts";
import { collectQuestionGallerySlides, QuestionMediaGalleryModal } from "./media-gallery";
import { composeOptionAnswer, composeTextAnswer, answerName, type ComposedAnswer } from "./model";
import { MediaOptionGrid, questionUsesMediaGrid } from "./media-option-grid";

/** Long recommendations get a taller field so the owner can read what they are accepting. */
const MULTILINE_THRESHOLD = 60;
/** The daemon's limits for a note and for a written answer. */
const NOTE_MAX_LENGTH = 2000;
const ANSWER_MAX_LENGTH = 4000;
const ThemedTrash = withUnistyles(Trash2);
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedSparkles = withUnistyles(Sparkles);
const ThemedCheck = withUnistyles(Check);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const checkMarkIcon = (theme: Theme) => ({ color: theme.colors.accentForeground });
const DISABLED_STATE = { disabled: true };
const ENABLED_STATE = { disabled: false };
const OTHER_OPTION_PREFIX = "__vorteo_other__";
const OPTION_ROW_DATA_KEY = "questionOptionRow";
const OPTION_ROW_ATTR = "data-question-option-row";

function resolveOtherOptionId(options: readonly QuestionOption[]): string {
  let candidate = OTHER_OPTION_PREFIX;
  while (options.some((option) => option.id === candidate)) {
    candidate = `${candidate}_`;
  }
  return candidate;
}

function useQuestionAnswerMediaSupported(
  serverId: string | undefined,
  askedBy: string | undefined,
): boolean {
  // COMPAT(agentQuestionAnswerMedia): added December 2026; hide photo controls on older daemons.
  return useSessionStore((state) =>
    Boolean(
      askedBy !== "daemon:lead-launch" &&
      serverId &&
      state.sessions[serverId]?.serverInfo?.features?.agentQuestionAnswerMedia === true,
    ),
  );
}

async function persistPickedQuestionPhoto(
  image: PickedImageAttachmentInput,
): Promise<AttachmentMetadata> {
  if (image.source.kind === "blob") {
    return persistAttachmentFromBlob({
      blob: image.source.blob,
      mimeType: image.mimeType,
      fileName: image.fileName,
    });
  }
  if (image.source.kind === "data_url") {
    return persistAttachmentFromDataUrl({
      dataUrl: image.source.dataUrl,
      mimeType: image.mimeType,
      fileName: image.fileName,
    });
  }
  return persistAttachmentFromFileUri({
    uri: image.source.uri,
    mimeType: image.mimeType,
    fileName: image.fileName,
  });
}

function useDraftAnswerPhotos({
  draftKey,
  enabled,
  disabled,
  attachments,
  addAttachments,
}: {
  /** A pick that finishes after the draft key changed deletes its photos instead of adding them. */
  draftKey: string;
  enabled: boolean;
  disabled: boolean;
  attachments: readonly AttachmentMetadata[];
  addAttachments: (items: readonly AttachmentMetadata[]) => void;
}) {
  const [processing, setProcessing] = useState(false);
  const processingRef = useRef(false);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const reportError = useReportActionError();
  const { pickImages } = useImageAttachmentPicker(reportError);

  useEffect(
    () => () => {
      mountedRef.current = false;
      generationRef.current += 1;
    },
    [],
  );

  useEffect(
    () => () => {
      generationRef.current += 1;
    },
    [draftKey],
  );

  const invalidate = useCallback(() => {
    generationRef.current += 1;
  }, []);

  const addPickedPhotos = useCallback(
    (images: PickedImageAttachmentInput[]) => {
      if (!enabled || disabled || processingRef.current || images.length === 0) return;
      const room = Math.max(0, QUESTION_ANSWER_MAX_ATTACHMENTS - attachments.length);
      if (room === 0) {
        reportError(
          new Error(`Attach at most ${QUESTION_ANSWER_MAX_ATTACHMENTS} images per answer.`),
        );
        return;
      }
      const batch = images.slice(0, room);
      if (images.length > room) {
        reportError(
          new Error(`Only ${QUESTION_ANSWER_MAX_ATTACHMENTS} images can be attached per answer.`),
        );
      }
      const runGeneration = generationRef.current;
      processingRef.current = true;
      setProcessing(true);
      void (async () => {
        const persisted: AttachmentMetadata[] = [];
        // Each saved photo is held from the moment it lands, so attachment clean-up never takes it.
        const holds: (() => void)[] = [];
        const isStale = () => !mountedRef.current || generationRef.current !== runGeneration;
        try {
          for (const image of batch) {
            if (isStale()) break;
            const saved = await persistPickedQuestionPhoto(image);
            holds.push(retainAttachmentForGarbageCollection(saved.id));
            if (isStale()) {
              await deleteAttachments([saved]);
              break;
            }
            if (!isAllowedQuestionAnswerImageMime(saved.mimeType)) {
              await deleteAttachments([saved]);
              reportError(
                new Error(
                  "Only PNG, JPEG, GIF, WebP, and AVIF images can be attached to question answers.",
                ),
              );
              continue;
            }
            if ((saved.byteSize ?? 0) > QUESTION_ANSWER_MAX_ATTACHMENT_BYTES) {
              await deleteAttachments([saved]);
              reportError(new Error("Attached images must be 25 MB or smaller."));
              continue;
            }
            persisted.push(saved);
          }
          if (isStale()) {
            if (persisted.length > 0) await deleteAttachments(persisted);
          } else if (persisted.length > 0) {
            addAttachments(persisted);
          }
        } catch (error) {
          if (persisted.length > 0) {
            await deleteAttachments(persisted);
          }
          if (!isStale()) reportError(error);
        } finally {
          for (const release of holds) release();
          processingRef.current = false;
          if (mountedRef.current) setProcessing(false);
        }
      })();
    },
    [addAttachments, attachments.length, disabled, enabled, reportError],
  );

  const pickPhotos = useCallback(() => {
    if (!enabled || disabled || processingRef.current) return;
    void pickImages()
      .then((images) => {
        if (images?.length) addPickedPhotos(images);
        return;
      })
      .catch(reportError);
  }, [addPickedPhotos, disabled, enabled, pickImages, reportError]);

  const pasteNativeImages = useCallback(
    (files: readonly NativePastedFile[]) => {
      if (!enabled || disabled) return;
      try {
        addPickedPhotos(normalizeNativePastedImages(files));
      } catch (error) {
        reportError(error);
      }
    },
    [addPickedPhotos, disabled, enabled, reportError],
  );

  return {
    processing,
    invalidate,
    pickPhotos,
    addPickedPhotos,
    pasteNativeImages,
    reportError,
  };
}

function AttachPhotoButton({
  disabled,
  onPress,
  testID,
}: {
  disabled: boolean;
  onPress: () => void;
  testID: string;
}) {
  const isTouch = useVortonTouch();
  const onSidebarSurface = useIsOnSidebarSurface();
  const buttonStyle = useMemo(
    () => [
      styles.attachPhotoButton,
      isTouch ? styles.attachPhotoButtonTouch : styles.attachPhotoButtonDesktop,
      !disabled &&
        (onSidebarSurface
          ? styles.attachPhotoButtonSidebarHoverable
          : styles.attachPhotoButtonHoverable),
      disabled && styles.deleteButtonDisabled,
    ],
    [disabled, isTouch, onSidebarSurface],
  );
  return (
    <Tooltip enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          onPress={onPress}
          disabled={disabled}
          style={buttonStyle}
          accessibilityRole="button"
          accessibilityLabel="Add photo"
          accessibilityState={disabled ? DISABLED_STATE : ENABLED_STATE}
          testID={testID}
        >
          {isWeb ? (
            <ImageIcon size={15} color="currentColor" />
          ) : (
            <ThemedImageIcon size={15} uniProps={mutedIcon} />
          )}
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="top" offset={6}>
        <TooltipText label="Add photo" description="Attach, paste, or drop screenshots" />
      </TooltipContent>
    </Tooltip>
  );
}

interface ControlsProps {
  serverId?: string;
  question: AgentQuestion;
  canAnswer: boolean;
  onAnswer: (answer: ComposedAnswer) => void;
  canDismiss?: boolean;
  onRequestDismiss?: () => void;
  shorthand?: ForgeShorthand | null;
  testIDPrefix: string;
}

function DeleteQuestionButton({
  questionId,
  disabled,
  onPress,
  testIDPrefix,
}: {
  questionId: string;
  disabled: boolean;
  onPress: () => void;
  testIDPrefix: string;
}) {
  const isTouch = useVortonTouch();
  const onSidebarSurface = useIsOnSidebarSurface();
  const buttonStyle = useMemo(
    () => [
      styles.deleteButton,
      isTouch ? styles.deleteButtonTouch : styles.deleteButtonDesktop,
      !disabled &&
        (onSidebarSurface ? styles.deleteButtonSidebarHoverable : styles.deleteButtonHoverable),
      disabled && styles.deleteButtonDisabled,
    ],
    [disabled, isTouch, onSidebarSurface],
  );
  return (
    <Tooltip enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          onPress={onPress}
          disabled={disabled}
          style={buttonStyle}
          accessibilityRole="button"
          accessibilityLabel="Delete question"
          accessibilityState={disabled ? DISABLED_STATE : ENABLED_STATE}
          testID={`${testIDPrefix}-delete-${questionId}`}
        >
          {isWeb ? (
            <Trash2 size={15} color="currentColor" />
          ) : (
            <ThemedTrash size={15} uniProps={mutedIcon} />
          )}
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="top" offset={6}>
        <TooltipText label="Delete question" description="Remove without answering" />
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Answer controls for one question. Free-text questions get one editable field pre-filled with the
 * recommendation. Option questions (choice, confirm, multi — both media tiles and plain lists) use
 * a unified select + always-visible note/custom-answer field + single Send button, with "Other
 * answer" included as the final selectable item whenever the agent allows custom answers.
 */
export function QuestionAnswerControls(props: ControlsProps) {
  const kind = props.question.input?.kind ?? "text";
  return kind === "text" ? <TextAnswer {...props} /> : <OptionAnswer {...props} />;
}

function TextAnswerActions({
  questionId,
  canAnswer,
  processing,
  hasAnswer,
  edited,
  mediaSupported,
  attachDisabled,
  canDismiss,
  onSend,
  onPickPhoto,
  onReset,
  onRequestDismiss,
  testIDPrefix,
}: {
  questionId: string;
  canAnswer: boolean;
  processing: boolean;
  hasAnswer: boolean;
  edited: boolean;
  mediaSupported: boolean;
  attachDisabled: boolean;
  canDismiss: boolean;
  onSend: () => void;
  onPickPhoto: () => void;
  onReset: () => void;
  onRequestDismiss?: () => void;
  testIDPrefix: string;
}) {
  return (
    <View style={styles.footerActions}>
      <Button
        variant="default"
        size="md"
        disabled={!canAnswer || processing || !hasAnswer}
        onPress={onSend}
        testID={`${testIDPrefix}-send-${questionId}`}
      >
        {edited ? "Send answer" : "Accept recommendation"}
      </Button>
      {mediaSupported ? (
        <AttachPhotoButton
          disabled={attachDisabled}
          onPress={onPickPhoto}
          testID={`${testIDPrefix}-attach-photo-${questionId}`}
        />
      ) : null}
      {edited ? (
        <Button
          variant="ghost"
          size="md"
          onPress={onReset}
          testID={`${testIDPrefix}-reset-${questionId}`}
        >
          Reset
        </Button>
      ) : null}
      {onRequestDismiss ? (
        <DeleteQuestionButton
          questionId={questionId}
          disabled={!canDismiss}
          onPress={onRequestDismiss}
          testIDPrefix={testIDPrefix}
        />
      ) : null}
    </View>
  );
}

function TextAnswer({
  serverId,
  question,
  canAnswer,
  onAnswer,
  canDismiss = false,
  onRequestDismiss,
  testIDPrefix,
}: ControlsProps) {
  const recommended = question.recommendedDefault;
  const mediaSupported = useQuestionAnswerMediaSupported(serverId, question.askedBy);
  const draftKey = questionDraftKey(serverId, question);
  // Shared with every other card showing this question, such as the left sidebar's.
  const {
    text: draft,
    textResetKey,
    setText,
    attachments,
    addAttachments,
    removeAttachment,
    clearAttachments,
  } = useQuestionDraft(draftKey, recommended);
  const setDraft = useCallback((value: string) => setText(value), [setText]);
  const photos = useDraftAnswerPhotos({
    draftKey,
    enabled: mediaSupported,
    disabled: !canAnswer,
    attachments,
    addAttachments,
  });
  const multiline =
    (question.input?.kind === "text" && question.input.multiline === true) ||
    recommended.length > MULTILINE_THRESHOLD ||
    // A line break in the default shows as one: a single-line input would drop it.
    recommended.includes("\n");
  const composed = composeTextAnswer(question, draft, attachments);
  const edited = composed.source === "edited" || attachments.length > 0;
  const busy = !canAnswer || photos.processing;
  const send = useCallback(() => {
    if (composed.answer && !photos.processing) onAnswer(composed);
  }, [composed, onAnswer, photos.processing]);
  const reset = useCallback(() => {
    photos.invalidate();
    setText(recommended, EVERY_CARD);
    clearAttachments();
  }, [clearAttachments, photos, recommended, setText]);
  return (
    <QuestionAnswerMediaInput
      enabled={mediaSupported}
      add={photos.addPickedPhotos}
      disabled={busy}
      onError={photos.reportError}
    >
      <View style={styles.stack} dataSet={KEYBOARD_REVEAL}>
        <FormTextInput
          size="md"
          initialValue={draft}
          resetKey={textResetKey}
          onChangeText={setDraft}
          onSubmitEditing={multiline ? undefined : send}
          onPasteImages={mediaSupported ? photos.pasteNativeImages : undefined}
          onPasteError={mediaSupported ? photos.reportError : undefined}
          editable={canAnswer}
          multiline={multiline}
          selectTextOnFocus
          maxLength={ANSWER_MAX_LENGTH}
          accessibilityLabel={`Answer: ${question.question}`}
          testID={`${testIDPrefix}-answer-${question.id}`}
        />
        {mediaSupported ? (
          <DraftAnswerMediaStrip
            attachments={attachments}
            disabled={busy}
            onRemove={removeAttachment}
            testIDPrefix={`${testIDPrefix}-draft-media-${question.id}`}
          />
        ) : null}
        <TextAnswerActions
          questionId={question.id}
          canAnswer={canAnswer}
          processing={photos.processing}
          hasAnswer={Boolean(composed.answer)}
          edited={edited}
          mediaSupported={mediaSupported}
          attachDisabled={busy || attachments.length >= QUESTION_ANSWER_MAX_ATTACHMENTS}
          canDismiss={canDismiss}
          onSend={send}
          onPickPhoto={photos.pickPhotos}
          onReset={reset}
          onRequestDismiss={onRequestDismiss}
          testIDPrefix={testIDPrefix}
        />
      </View>
    </QuestionAnswerMediaInput>
  );
}

interface ComposerMediaProps {
  supported: boolean;
  attachments: readonly AttachmentMetadata[];
  processing: boolean;
  onPick: () => void;
  onAdd: (images: PickedImageAttachmentInput[]) => void;
  onPasteNative: (files: readonly NativePastedFile[]) => void;
  onRemove: (id: string) => void;
  onError: (message: string) => void;
}

/** A full-screen sheet keeps this whole box, Send included, above the on-screen keyboard. */
const KEYBOARD_REVEAL = { keyboardReveal: "true" };

interface UnifiedAnswerState {
  pickedId: string | undefined;
  pickedOption: QuestionOption | undefined;
  realSelected: string[];
  otherSelected: boolean;
  isOtherOnly: boolean;
  notePlaceholder: string;
  noteLabel: string;
  canSend: boolean;
  sendLabel: string;
  hint: string | null;
  hintTone: "muted" | "error";
}

function overLimitHint(kind: "Answer" | "Note", overBy: number, limit: number): string {
  const unit = overBy === 1 ? "character" : "characters";
  return `${kind} is ${overBy.toLocaleString()} ${unit} over the ${limit.toLocaleString()}-character limit.`;
}

function resolveUnifiedNoteCopy(input: {
  questionTitle: string;
  multi: boolean;
  isOtherOnly: boolean;
  otherSelected: boolean;
  pickedOption: QuestionOption | undefined;
}): { notePlaceholder: string; noteLabel: string } {
  const { questionTitle, multi, isOtherOnly, otherSelected, pickedOption } = input;
  if (isOtherOnly) {
    return {
      notePlaceholder: "Write your own answer…",
      noteLabel: `Other answer: ${questionTitle}`,
    };
  }
  if (pickedOption?.needsNote) {
    return {
      notePlaceholder: `Say what ${answerName(pickedOption)} means here (required)…`,
      noteLabel: `Note for ${answerName(pickedOption)}`,
    };
  }
  if (multi && otherSelected) {
    return {
      notePlaceholder: "Write your other answer (required)…",
      noteLabel: `Other answer: ${questionTitle}`,
    };
  }
  return {
    notePlaceholder: "Add a note (optional)…",
    noteLabel: pickedOption ? `Note for ${answerName(pickedOption)}` : "Note on your selection",
  };
}

function resolveUnifiedSendState(input: {
  multi: boolean;
  isOtherOnly: boolean;
  otherSelected: boolean;
  pickedId: string | undefined;
  pickedOption: QuestionOption | undefined;
  hasNoteContent: boolean;
  overBy: number;
  maxLength: number;
  fits: boolean;
  range: { min: number; max: number };
}): { canSend: boolean; hint: string | null; hintTone: "muted" | "error" } {
  const {
    multi,
    isOtherOnly,
    otherSelected,
    pickedId,
    pickedOption,
    hasNoteContent,
    overBy,
    maxLength,
    fits,
    range,
  } = input;
  if (overBy > 0) {
    return {
      canSend: false,
      hint: overLimitHint(isOtherOnly ? "Answer" : "Note", overBy, maxLength),
      hintTone: "error",
    };
  }
  if (isOtherOnly) return { canSend: hasNoteContent, hint: null, hintTone: "muted" };
  if (multi) {
    return {
      canSend: fits && (!otherSelected || hasNoteContent),
      hint: fits ? null : rangeHint(range),
      hintTone: "muted",
    };
  }
  return {
    canSend: Boolean(pickedOption) && (!pickedOption?.needsNote || hasNoteContent),
    hint: pickedId ? null : "Choose one.",
    hintTone: "muted",
  };
}

function resolveUnifiedAnswerState(input: {
  question: AgentQuestion;
  options: readonly QuestionOption[];
  selected: readonly string[];
  multi: boolean;
  allowsOther: boolean;
  otherOptionId: string;
  hasNoteContent: boolean;
  trimmedLength: number;
}): UnifiedAnswerState {
  const {
    question,
    options,
    selected,
    multi,
    allowsOther,
    otherOptionId,
    hasNoteContent,
    trimmedLength,
  } = input;
  const realOptionIds = new Set(options.map((option) => option.id));
  const realSelected = selected.filter((id) => realOptionIds.has(id));
  const otherSelected = allowsOther && selected.includes(otherOptionId);
  const pickedId = multi
    ? undefined
    : selected.find((id) => (allowsOther && id === otherOptionId) || realOptionIds.has(id));
  const pickedOption =
    !multi && pickedId && pickedId !== otherOptionId
      ? options.find((option) => option.id === pickedId)
      : undefined;
  const isOtherOnly =
    (!multi && pickedId === otherOptionId) || (multi && otherSelected && realSelected.length === 0);
  const maxLength = isOtherOnly ? ANSWER_MAX_LENGTH : NOTE_MAX_LENGTH;
  const overBy = Math.max(0, trimmedLength - maxLength);
  const range = multiRange(question.input, options.length);
  const fits = realSelected.length >= range.min && realSelected.length <= range.max;
  const { notePlaceholder, noteLabel } = resolveUnifiedNoteCopy({
    questionTitle: question.question,
    multi,
    isOtherOnly,
    otherSelected,
    pickedOption,
  });
  const { canSend, hint, hintTone } = resolveUnifiedSendState({
    multi,
    isOtherOnly,
    otherSelected,
    pickedId,
    pickedOption,
    hasNoteContent,
    overBy,
    maxLength,
    fits,
    range,
  });

  return {
    pickedId,
    pickedOption,
    realSelected,
    otherSelected,
    isOtherOnly,
    notePlaceholder,
    noteLabel,
    canSend,
    sendLabel: multi && !isOtherOnly ? "Send selection" : "Send answer",
    hint,
    hintTone,
  };
}

function OptionAnswer({
  serverId,
  question,
  canAnswer,
  onAnswer,
  canDismiss = false,
  onRequestDismiss,
  shorthand,
  testIDPrefix,
}: ControlsProps) {
  const input = question.input;
  const options = useMemo(() => questionOptions(input), [input]);
  const allowsOther = questionAllowsOther(input);
  const otherOptionId = useMemo(() => resolveOtherOptionId(options), [options]);
  const displayOptions = useMemo<QuestionOption[]>(() => {
    if (!allowsOther) return options;
    return [
      ...options,
      {
        id: otherOptionId,
        label: "Other answer",
        description: "Write your own answer below",
        needsNote: true,
      },
    ];
  }, [allowsOther, options, otherOptionId]);
  const slides = useMemo(() => collectQuestionGallerySlides(question), [question]);
  const httpBase = usePreviewsHttpBase(serverId ?? "");
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  const noteInputRef = useRef<ComponentRef<typeof FormTextInput> | null>(null);
  const openOptionMedia = useCallback(
    (optionId: string) => {
      const idx = slides.findIndex((slide) => slide.optionId === optionId);
      setGalleryIndex(idx >= 0 ? idx : 0);
    },
    [slides],
  );
  const closeGallery = useCallback(() => setGalleryIndex(null), []);
  const recommended = useMemo(
    () => new Set(question.recommendedOptionIds ?? []),
    [question.recommendedOptionIds],
  );
  const multi = input?.kind === "multi";
  const grid = questionUsesMediaGrid(input?.kind, options);
  const mediaSupported = useQuestionAnswerMediaSupported(serverId, question.askedBy);
  const draftKey = questionDraftKey(serverId, question);
  const draft = useQuestionDraft(draftKey, question.recommendedDefault);
  const { setSelected, setComposerText, attachments, addAttachments, removeAttachment } = draft;
  const photos = useDraftAnswerPhotos({
    draftKey,
    enabled: mediaSupported,
    disabled: !canAnswer,
    attachments,
    addAttachments,
  });
  const selected = useMemo(() => draft.selected ?? [...recommended], [draft.selected, recommended]);
  const text = draft.composerText;
  const trimmedLength = text.trim().length;
  const hasNoteContent = trimmedLength > 0 || attachments.length > 0;
  const answerState = useMemo(
    () =>
      resolveUnifiedAnswerState({
        question,
        options,
        selected,
        multi,
        allowsOther,
        otherOptionId,
        hasNoteContent,
        trimmedLength,
      }),
    [allowsOther, hasNoteContent, multi, options, otherOptionId, question, selected, trimmedLength],
  );

  const pick = useCallback(
    (id: string) => {
      setSelected(() => [id]);
      const option = options.find((item) => item.id === id);
      if (id === otherOptionId || option?.needsNote) {
        noteInputRef.current?.focus();
      }
    },
    [options, otherOptionId, setSelected],
  );
  const toggle = useCallback(
    (id: string) => {
      const turningOtherOn = id === otherOptionId && !selected.includes(id);
      setSelected((current) => {
        const base = current ?? [...recommended];
        return base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
      });
      if (turningOtherOn) {
        noteInputRef.current?.focus();
      }
    },
    [otherOptionId, recommended, selected, setSelected],
  );
  const handleNoteChange = useCallback(
    (nextText: string) => {
      setComposerText(nextText);
      if (!multi && !answerState.pickedId && allowsOther && nextText.length > 0) {
        setSelected(() => [otherOptionId]);
      }
    },
    [allowsOther, answerState.pickedId, multi, otherOptionId, setComposerText, setSelected],
  );
  const handleGalleryNoteChange = useCallback(
    (optionId: string, nextText: string) => {
      setComposerText(nextText);
      if (nextText.length > 0 && !multi) {
        setSelected(() => [optionId]);
      }
    },
    [multi, setComposerText, setSelected],
  );
  const chooseFromGallery = useCallback(
    (id: string): boolean => {
      if (photos.processing) return false;
      const option = options.find((item) => item.id === id);
      if (!option) return false;
      const words = text.trim();
      if (words.length > NOTE_MAX_LENGTH) {
        if (!multi) {
          setSelected(() => [id]);
        }
        return false;
      }
      if (option.needsNote && !words && attachments.length === 0) {
        if (!multi) {
          setSelected(() => [id]);
        }
        return false;
      }
      onAnswer(composeOptionAnswer(question, [id], words, attachments));
      return true;
    },
    [attachments, multi, onAnswer, options, photos.processing, question, setSelected, text],
  );
  const handleSend = useCallback(() => {
    if (!canAnswer || photos.processing || !answerState.canSend) return;
    if (answerState.isOtherOnly) {
      const composed = composeTextAnswer(question, text, attachments);
      if (composed.answer) onAnswer(composed);
      return;
    }
    const words = text.trim();
    if (words.length > NOTE_MAX_LENGTH) return;
    if (multi) {
      onAnswer(composeOptionAnswer(question, answerState.realSelected, words, attachments));
      return;
    }
    if (answerState.pickedOption) {
      onAnswer(composeOptionAnswer(question, [answerState.pickedOption.id], words, attachments));
    }
  }, [
    answerState.canSend,
    answerState.isOtherOnly,
    answerState.pickedOption,
    answerState.realSelected,
    attachments,
    canAnswer,
    multi,
    onAnswer,
    photos.processing,
    question,
    text,
  ]);

  const disabled = !canAnswer || photos.processing;
  const media = useMemo<ComposerMediaProps>(
    () => ({
      supported: mediaSupported,
      attachments,
      processing: photos.processing,
      onPick: photos.pickPhotos,
      onAdd: photos.addPickedPhotos,
      onPasteNative: photos.pasteNativeImages,
      onRemove: removeAttachment,
      onError: photos.reportError,
    }),
    [
      attachments,
      mediaSupported,
      photos.addPickedPhotos,
      photos.pasteNativeImages,
      photos.pickPhotos,
      photos.processing,
      photos.reportError,
      removeAttachment,
    ],
  );
  // The gallery writes the same draft, so the card's always-visible box re-reads on close.
  const cardResetKey = `${draft.composerTextResetKey}:${galleryIndex === null ? "card" : "gallery"}`;

  return (
    <View style={styles.stack}>
      {grid ? (
        <MediaOptionGrid
          question={question}
          options={displayOptions}
          multi={multi}
          recommended={recommended}
          selected={selected}
          disabled={disabled}
          httpBase={httpBase}
          onToggle={multi ? toggle : pick}
          onOpenMedia={openOptionMedia}
          shorthand={shorthand}
          testIDPrefix={testIDPrefix}
        />
      ) : (
        <OptionList
          question={question}
          options={displayOptions}
          multi={multi}
          recommended={recommended}
          selected={selected}
          disabled={disabled}
          onSelect={multi ? toggle : pick}
          shorthand={shorthand}
          testIDPrefix={testIDPrefix}
        />
      )}
      {galleryIndex !== null && slides.length > 0 ? (
        <QuestionMediaGalleryModal
          question={question}
          slides={slides}
          initialIndex={galleryIndex}
          httpBase={httpBase}
          canAnswer={canAnswer}
          selectedOptionIds={selected}
          note={text}
          noteResetKey={draft.composerTextResetKey}
          onChangeNote={handleGalleryNoteChange}
          onSelectOption={chooseFromGallery}
          onToggleMultiOption={toggle}
          onClose={closeGallery}
        />
      ) : null}
      <OptionAnswerComposer
        questionId={question.id}
        inputRef={noteInputRef}
        value={text}
        resetKey={cardResetKey}
        placeholder={answerState.notePlaceholder}
        label={answerState.noteLabel}
        sendLabel={answerState.sendLabel}
        hint={answerState.hint}
        hintTone={answerState.hintTone}
        canSend={answerState.canSend}
        canAnswer={canAnswer}
        disabled={disabled}
        canDismiss={canDismiss}
        media={media}
        onChangeText={handleNoteChange}
        onSend={handleSend}
        onRequestDismiss={onRequestDismiss}
        testIDPrefix={testIDPrefix}
      />
    </View>
  );
}

/** Always-visible note/custom-answer field and single Send bar shared by all option questions. */
function OptionAnswerComposer({
  questionId,
  inputRef,
  value,
  resetKey,
  placeholder,
  label,
  sendLabel,
  hint,
  hintTone,
  canSend,
  canAnswer,
  disabled,
  canDismiss,
  media,
  onChangeText,
  onSend,
  onRequestDismiss,
  testIDPrefix,
}: {
  questionId: string;
  inputRef: React.RefObject<ComponentRef<typeof FormTextInput> | null>;
  value: string;
  resetKey: string;
  placeholder: string;
  label: string;
  sendLabel: string;
  hint: string | null;
  hintTone: "muted" | "error";
  canSend: boolean;
  canAnswer: boolean;
  disabled: boolean;
  canDismiss: boolean;
  media: ComposerMediaProps;
  onChangeText: (value: string) => void;
  onSend: () => void;
  onRequestDismiss?: () => void;
  testIDPrefix: string;
}) {
  const attachDisabled = disabled || media.attachments.length >= QUESTION_ANSWER_MAX_ATTACHMENTS;
  return (
    <QuestionAnswerMediaInput
      enabled={media.supported}
      add={media.onAdd}
      disabled={disabled}
      onError={media.onError}
    >
      <View style={styles.composer} dataSet={KEYBOARD_REVEAL}>
        <FormTextInput
          ref={inputRef}
          size="md"
          initialValue={value}
          resetKey={resetKey}
          onChangeText={onChangeText}
          onSubmitEditing={onSend}
          onPasteImages={media.supported ? media.onPasteNative : undefined}
          onPasteError={media.supported ? media.onError : undefined}
          editable={canAnswer}
          placeholder={placeholder}
          accessibilityLabel={label}
          testID={`${testIDPrefix}-note-${questionId}`}
        />
        {media.supported ? (
          <DraftAnswerMediaStrip
            attachments={media.attachments}
            disabled={disabled}
            onRemove={media.onRemove}
            testIDPrefix={`${testIDPrefix}-note-${questionId}-media`}
          />
        ) : null}
        <View style={styles.footerActions}>
          <Button
            variant="default"
            size="md"
            disabled={disabled || !canSend}
            onPress={onSend}
            testID={`${testIDPrefix}-submit-${questionId}`}
          >
            {sendLabel}
          </Button>
          {media.supported ? (
            <AttachPhotoButton
              disabled={attachDisabled}
              onPress={media.onPick}
              testID={`${testIDPrefix}-attach-photo-${questionId}`}
            />
          ) : null}
          {hint ? (
            <Text
              style={hintTone === "error" ? styles.hintError : styles.hint}
              aria-live={hintTone === "error" ? "polite" : undefined}
              testID={`${testIDPrefix}-hint-${questionId}`}
            >
              {hint}
            </Text>
          ) : null}
          {onRequestDismiss ? (
            <DeleteQuestionButton
              questionId={questionId}
              disabled={!canDismiss || disabled}
              onPress={onRequestDismiss}
              testIDPrefix={testIDPrefix}
            />
          ) : null}
        </View>
      </View>
    </QuestionAnswerMediaInput>
  );
}

function SelectionMark({ multi, selected }: { multi: boolean; selected: boolean }) {
  return (
    <View
      style={[
        styles.selectMark,
        multi ? styles.selectMarkMulti : styles.selectMarkSingle,
        selected ? styles.selectMarkSelected : styles.selectMarkIdle,
      ]}
      pointerEvents="none"
    >
      {selected ? <ThemedCheck size={12} strokeWidth={2.5} uniProps={checkMarkIcon} /> : null}
    </View>
  );
}

const OPTION_LIST_KEY_STEPS: Record<string, number> = {
  ArrowUp: -1,
  ArrowLeft: -1,
  ArrowDown: 1,
  ArrowRight: 1,
};

/** Moves focus between option rows with arrow keys and selects the focused row on Space. */
function useOptionListKeys(onSelect: (id: string) => void, disabled: boolean) {
  return useCallback(
    (event: {
      key: string;
      target: unknown;
      currentTarget: unknown;
      preventDefault: () => void;
    }) => {
      const target = event.target as HTMLElement | null;
      const group = event.currentTarget as HTMLElement | null;
      const id = target?.getAttribute?.(OPTION_ROW_ATTR);
      if (!id || !group?.querySelectorAll) return;
      if (event.key === " " || event.key === "Spacebar") {
        // react-native-web presses on Enter for every role, but on Space only for buttons.
        event.preventDefault();
        if (!disabled) onSelect(id);
        return;
      }
      const step = OPTION_LIST_KEY_STEPS[event.key];
      if (step === undefined) return;
      const rows = [...group.querySelectorAll<HTMLElement>(`[${OPTION_ROW_ATTR}]`)];
      const next = rows[rows.indexOf(target!) + step];
      if (!next) return;
      event.preventDefault();
      next.focus();
    },
    [disabled, onSelect],
  );
}

function OptionList({
  question,
  options,
  multi,
  recommended,
  selected,
  disabled,
  onSelect,
  shorthand,
  testIDPrefix,
}: {
  question: AgentQuestion;
  options: QuestionOption[];
  multi: boolean;
  recommended: ReadonlySet<string>;
  selected: readonly string[];
  disabled: boolean;
  onSelect: (id: string) => void;
  shorthand?: ForgeShorthand | null;
  testIDPrefix: string;
}) {
  const isConfirm = question.input?.kind === "confirm";
  const onSidebarSurface = useIsOnSidebarSurface();
  const optionHoverStyle = onSidebarSurface
    ? styles.optionRowSidebarHoverable
    : styles.optionRowRaisedHoverable;
  const onKeyDown = useOptionListKeys(onSelect, disabled);
  const keyProps = isWeb ? ({ onKeyDown } as object) : null;
  return (
    <View
      {...keyProps}
      style={isConfirm ? styles.confirmList : styles.optionList}
      accessibilityRole={multi ? undefined : "radiogroup"}
      role={multi ? "group" : undefined}
      accessibilityLabel={question.question}
    >
      {options.map((option) => {
        const isSelected = selected.includes(option.id);
        const isRecommended = recommended.has(option.id);
        return (
          <View
            key={option.id}
            style={[
              isConfirm ? styles.confirmOptionRow : styles.selectOptionRow,
              isSelected && styles.selectOptionRowSelected,
            ]}
            testID={`${testIDPrefix}-choice-row-${question.id}-${option.id}`}
          >
            <SelectRow
              option={option}
              multi={multi}
              compact={isConfirm}
              selected={isSelected}
              recommended={isRecommended}
              disabled={disabled}
              hoverStyle={!isSelected && !disabled ? optionHoverStyle : null}
              onSelect={onSelect}
              testID={`${testIDPrefix}-option-${question.id}-${option.id}`}
            />
            {option.description ? (
              <LinkedText
                selectable={isNative || undefined}
                style={[styles.description, styles.checkDescription]}
                shorthand={shorthand}
              >
                {option.description}
              </LinkedText>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function SelectRow({
  option,
  multi,
  compact,
  selected,
  recommended,
  disabled,
  hoverStyle: hoverRowStyle,
  onSelect,
  testID,
}: {
  option: QuestionOption;
  multi: boolean;
  compact: boolean;
  selected: boolean;
  recommended: boolean;
  disabled: boolean;
  hoverStyle: StyleProp<ViewStyle>;
  onSelect: (id: string) => void;
  testID: string;
}) {
  const press = useCallback(() => onSelect(option.id), [onSelect, option.id]);
  const accessibilityState = useMemo(
    () => (multi ? { checked: selected, disabled } : { selected, disabled }),
    [disabled, multi, selected],
  );
  const dataSet = useMemo(() => ({ [OPTION_ROW_DATA_KEY]: option.id }), [option.id]);
  const rowStyle = useMemo(() => [styles.checkRow, hoverRowStyle], [hoverRowStyle]);
  return (
    <PressHighlight
      accessibilityRole={multi ? "checkbox" : "radio"}
      accessibilityLabel={recommended ? `${option.label}, recommended` : option.label}
      accessibilityState={accessibilityState}
      aria-checked={selected}
      disabled={disabled}
      onPress={press}
      style={rowStyle}
      dataSet={dataSet}
      testID={testID}
    >
      <SelectionMark multi={multi} selected={selected} />
      <View style={compact ? styles.checkTextCompact : styles.checkText}>
        <Text style={styles.label}>{option.label}</Text>
        {recommended ? (
          <View style={styles.recommendedRow}>
            <ThemedSparkles size={12} uniProps={mutedIcon} />
            <Text style={styles.recommendedTag}>Recommended</Text>
          </View>
        ) : null}
      </View>
    </PressHighlight>
  );
}

function multiRange(input: AgentQuestion["input"], total: number): { min: number; max: number } {
  if (input?.kind !== "multi") return { min: 0, max: total };
  return { min: input.min ?? 0, max: Math.min(input.max ?? total, total) };
}

function rangeHint({ min, max }: { min: number; max: number }): string {
  if (min === max) return `Choose ${min}.`;
  return `Choose ${min} to ${max}.`;
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing[2], width: "100%" },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  footerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    width: "100%",
  },
  deleteButton: {
    marginLeft: "auto",
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    ...(isWeb ? { userSelect: "none" as const } : {}),
    _web: { color: theme.colors.foregroundMuted },
  },
  deleteButtonDesktop: { width: 32, height: 32 },
  deleteButtonTouch: { width: 44, height: 44 },
  deleteButtonHoverable: hoverStyle({
    backgroundColor: theme.colors.interactionHighlight,
    color: theme.colors.statusDanger,
  }),
  deleteButtonSidebarHoverable: hoverStyle({
    backgroundColor: theme.colors.surfaceSidebarHover,
    color: theme.colors.statusDanger,
  }),
  deleteButtonDisabled: { opacity: 0.45 },
  attachPhotoButton: {
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    ...(isWeb ? { userSelect: "none" as const } : {}),
    _web: { color: theme.colors.foregroundMuted },
  },
  attachPhotoButtonDesktop: { width: 32, height: 32 },
  attachPhotoButtonTouch: { width: 44, height: 44 },
  attachPhotoButtonHoverable: hoverStyle({
    backgroundColor: theme.colors.interactionHighlight,
    color: theme.colors.foreground,
  }),
  attachPhotoButtonSidebarHoverable: hoverStyle({
    backgroundColor: theme.colors.surfaceSidebarHover,
    color: theme.colors.foreground,
  }),
  optionList: { gap: theme.spacing[1] },
  confirmList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  selectOptionRow: {
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.appearance ? 0 : 1,
    borderColor: theme.appearance ? "transparent" : theme.colors.controlBorder,
    overflow: "hidden",
  },
  confirmOptionRow: {
    minWidth: 120,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.appearance ? 0 : 1,
    borderColor: theme.appearance ? "transparent" : theme.colors.controlBorder,
    overflow: "hidden",
  },
  selectOptionRowSelected: {
    backgroundColor: theme.colors.accentSubtle,
    borderColor: theme.appearance ? "transparent" : theme.colors.accent,
  },
  optionRowSidebarHoverable: hoverStyle({ backgroundColor: theme.colors.surfaceSidebarHover }),
  optionRowRaisedHoverable: hoverStyle({ backgroundColor: theme.colors.hoverFill }),
  selectMark: {
    width: 20,
    height: 20,
    marginTop: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  selectMarkSingle: { borderRadius: theme.borderRadius.full },
  selectMarkMulti: { borderRadius: theme.borderRadius.sm },
  selectMarkSelected: { backgroundColor: theme.colors.accent },
  selectMarkIdle: {
    borderWidth: 1.5,
    borderColor: theme.colors.foregroundExtraMuted,
  },
  composer: { gap: theme.spacing[2], width: "100%" },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    minHeight: 44,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: 10,
    ...(isWeb ? { userSelect: "none" as const } : {}),
  },
  checkDescription: {
    paddingLeft: theme.spacing[3] + 20 + theme.spacing[3],
    paddingRight: theme.spacing[3],
    paddingBottom: 10,
    marginTop: -4,
  },
  checkText: { flex: 1, minWidth: 0, gap: 2 },
  checkTextCompact: { flexShrink: 1, minWidth: 0, gap: 2 },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 20,
  },
  recommendedRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  recommendedTag: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  hintError: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
  },
  description: {
    // Reading text keeps a comfortable line in a wide view; controls use the full width.
    maxWidth: 760,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
}));
