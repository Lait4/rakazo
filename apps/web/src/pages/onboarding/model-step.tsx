import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { ModelApiProtocol } from "@rakazo/contracts";
import { MODEL_API_PROTOCOLS } from "@rakazo/contracts";
import { isUnlistedCompatibleModel } from "@rakazo/core";
import {
  Button,
  Disclosure,
  Input,
  SectionHeading,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { FoundModelPicker } from "../../components/models/FoundModelPicker";
import { ModelHeadersEditor } from "../../components/models/ModelHeadersEditor";
import { SubscriptionSignInSteps } from "../../components/models/SubscriptionSignInSteps";
import { CompatibleKeyField } from "../model-settings/compatible-key-field";
import type { OnboardingModel } from "./use-onboarding-model";

const CUSTOM_MODEL_OPTION = "__rakazo_custom_model__";

export function ModelStep({ model, fieldId }: { model: OnboardingModel; fieldId: string }) {
  const { t } = useLingui();
  const {
    acceptsKey,
    accountId,
    apiKey,
    cancelOAuthAttempt,
    canSaveModel,
    compatibleKeyRequired,
    chooseProvider,
    credits,
    endpointPreset,
    error,
    fundWithCredits,
    gatewayId,
    projectId,
    region,
    isOpenAiCompatible,
    modelId,
    modelItems,
    modelsForProvider,
    needsGateway,
    needsProject,
    needsRouting,
    provider,
    providerItems,
    providerOptions,
    providerValue,
    saveModel,
    selected,
    setAccountId,
    setGatewayId,
    setProjectId,
    setRegion,
    setModelId,
    setThinkingLevel,
    subscriptionSignIn,
    updateApiKey,
  } = model;

  return (
    <div>
      <h1 className="text-display font-medium text-foreground">
        <Trans>Connect a model</Trans>
      </h1>
      <p className="mt-2 text-body text-muted-foreground">
        <Trans>One connection is enough to get started. You can add more later in Settings.</Trans>
      </p>

      <section className="mt-8">
        <SectionHeading as="h2" variant="label">
          <Trans>Provider</Trans>
        </SectionHeading>
        <Select
          value={providerValue}
          onValueChange={(value) => {
            if (typeof value !== "string" || !value) return;
            chooseProvider(value);
          }}
          items={providerItems}
        >
          <SelectTrigger aria-label={t`Provider`} className="mt-2 w-full">
            <SelectValue placeholder={t`Choose a provider`} />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {providerOptions.main.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
            {providerOptions.main.length && providerOptions.rest.length ? (
              <SelectSeparator />
            ) : null}
            <SelectGroup>
              {providerOptions.rest.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </section>

      {provider ? (
        <>
          {isOpenAiCompatible && !endpointPreset ? (
            <StepSection title={t`Server`} hint={t`Rakazo reads the model list from this address.`}>
              <CompatibleServerUrl model={model} fieldId={fieldId} />
            </StepSection>
          ) : null}
          {subscriptionSignIn ? (
            <StepSection title={t`Sign in`}>
              <SubscriptionSignIn model={model} />
            </StepSection>
          ) : null}
          {needsRouting && acceptsKey ? (
            <StepSection title={t`Routing`}>
              <div className="grid gap-4">
                <label
                  htmlFor={`${fieldId}-account-id`}
                  className="block text-body font-medium text-foreground"
                >
                  {needsProject ? <Trans>Project ID</Trans> : <Trans>Account ID</Trans>}
                  <Input
                    id={`${fieldId}-account-id`}
                    value={needsProject ? projectId : accountId}
                    onChange={(event) =>
                      (needsProject ? setProjectId : setAccountId)(event.target.value)
                    }
                    autoComplete="off"
                    spellCheck={false}
                    className="mt-2"
                  />
                </label>
                {needsGateway || needsProject ? (
                  <label
                    htmlFor={`${fieldId}-gateway-id`}
                    className="block text-body font-medium text-foreground"
                  >
                    {needsProject ? <Trans>Region</Trans> : <Trans>Gateway ID</Trans>}
                    <Input
                      id={`${fieldId}-gateway-id`}
                      value={needsProject ? region : gatewayId}
                      onChange={(event) =>
                        (needsProject ? setRegion : setGatewayId)(event.target.value)
                      }
                      autoComplete="off"
                      spellCheck={false}
                      className="mt-2"
                    />
                  </label>
                ) : null}
              </div>
            </StepSection>
          ) : null}
          {acceptsKey ? (
            <StepSection title={t`Access`}>
              {isOpenAiCompatible ? (
                <CompatibleKeyField
                  className="block text-body text-muted-foreground"
                  keyRequired={compatibleKeyRequired}
                >
                  <Input
                    aria-label={t`API key`}
                    value={apiKey}
                    onChange={(e) => updateApiKey(e.target.value)}
                    required={compatibleKeyRequired}
                    placeholder={compatibleKeyRequired ? undefined : t`Optional`}
                    type="password"
                    autoComplete="new-password"
                    className="mt-2"
                  />
                </CompatibleKeyField>
              ) : (
                <label
                  htmlFor={`${fieldId}-api-key`}
                  className="block text-body font-medium text-foreground"
                >
                  {subscriptionSignIn ? <Trans>Or paste an API key</Trans> : <Trans>API key</Trans>}
                  <Input
                    id={`${fieldId}-api-key`}
                    value={apiKey}
                    onChange={(e) => updateApiKey(e.target.value)}
                    placeholder="sk-…"
                    type="password"
                    autoComplete="new-password"
                    className="mt-2"
                  />
                </label>
              )}
            </StepSection>
          ) : null}
          {isOpenAiCompatible || (!isOpenAiCompatible && acceptsKey && modelItems.length) ? (
            <StepSection title={t`Model`}>
              {isOpenAiCompatible ? (
                <CompatibleModelSelection model={model} />
              ) : (
                <div className="block text-body text-foreground">
                  <Select
                    value={selected?.id ?? modelId}
                    onValueChange={(value) => {
                      if (typeof value !== "string" || !value) return;
                      if (value === modelId) return;
                      cancelOAuthAttempt("replaced");
                      setModelId(value);
                      setThinkingLevel(null);
                    }}
                    items={modelItems}
                  >
                    <SelectTrigger aria-label={t`Model`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {modelsForProvider.map((entry) => (
                          <SelectItem key={`${entry.provider}:${entry.id}`} value={entry.id}>
                            {entry.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              )}
            </StepSection>
          ) : null}
        </>
      ) : null}
      {error ? <p className="mt-3 text-body text-destructive">{error}</p> : null}
      <Button
        className="mt-8"
        disabled={!credits && !canSaveModel}
        onClick={() => void (credits ? fundWithCredits() : saveModel())}
      >
        <Trans>Continue</Trans>
      </Button>
    </div>
  );
}

/** A bordered step keeps the connection form scannable: server, access, then model. */
function StepSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="mt-6 border-t border-border pt-5">
      <SectionHeading as="h2" variant="label">
        {title}
      </SectionHeading>
      {hint ? <p className="mt-1 text-caption text-muted-foreground">{hint}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function CompatibleServerUrl({ model, fieldId }: { model: OnboardingModel; fieldId: string }) {
  const { t } = useLingui();
  const anthropicWire = model.apiProtocol === "anthropic-messages";
  const protocolItems = MODEL_API_PROTOCOLS.map((protocol) => ({
    value: protocol.key,
    label: protocol.title,
  }));
  return (
    <div className="block">
      <label
        htmlFor={`${fieldId}-base-url`}
        className="block text-body font-medium text-foreground"
      >
        <Trans>Server URL</Trans>
        <Input
          id={`${fieldId}-base-url`}
          value={model.baseUrl}
          onChange={(e) => model.updateBaseUrl(e.target.value)}
          aria-label={t`Compatible server URL`}
          placeholder={anthropicWire ? "http://127.0.0.1:8000" : "http://127.0.0.1:8000/v1"}
          autoComplete="off"
          className="mt-2"
        />
      </label>
      <div className="mt-4 block text-body font-medium text-foreground">
        <span>
          <Trans>Protocol</Trans>
        </span>
        <Select
          value={model.apiProtocol}
          onValueChange={(value) => {
            if (typeof value !== "string" || !value) return;
            model.updateApiProtocol(value as ModelApiProtocol);
          }}
          items={protocolItems}
        >
          <SelectTrigger aria-label={t`Protocol`} className="mt-2 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {protocolItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="mt-2 text-caption text-muted-foreground">
          <Trans>An Anthropic-compatible endpoint speaks Anthropic Messages.</Trans>
        </p>
      </div>
    </div>
  );
}

function CompatibleModelSelection({ model }: { model: OnboardingModel }) {
  const { t } = useLingui();
  const {
    discoveryReady,
    endpointPreset,
    headerRows,
    manualModelId,
    modelId,
    discoverModels,
    probeError,
    probeModels,
    probing,
    resetOpenAiCompatibleProbe,
    setHeaderRows,
    setManualModelId,
    setModelId,
  } = model;

  return (
    <div className="block text-body text-foreground">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!discoveryReady || probing}
          onClick={discoverModels}
        >
          <Trans>Fetch models</Trans>
        </Button>
        {probing ? (
          <span className="text-caption text-muted-foreground" role="status">
            <Trans>Fetching…</Trans>
          </span>
        ) : null}
        {!probing && probeModels.length ? (
          <span className="text-caption text-muted-foreground" role="status">
            <Plural value={probeModels.length} one="# model found" other="# models found" />
          </span>
        ) : null}
      </div>
      {!discoveryReady ? (
        <p className="mt-2 text-caption text-muted-foreground">
          <Trans>Enter the server URL and API key first, then fetch.</Trans>
        </p>
      ) : null}
      <div className="mt-4 block">
        {probeModels.length && !manualModelId ? (
          <FoundModelPicker
            models={probeModels}
            value={modelId}
            onChange={(next) => {
              setManualModelId(next === CUSTOM_MODEL_OPTION);
              setModelId(next === CUSTOM_MODEL_OPTION ? "" : next);
            }}
            otherValue={CUSTOM_MODEL_OPTION}
          />
        ) : (
          <Input
            value={modelId}
            onChange={(e) => {
              setManualModelId(true);
              setModelId(e.target.value);
            }}
            aria-label={t`Model id`}
            placeholder="exact-model-id"
            className="mt-2"
          />
        )}
        {probeModels.length && manualModelId ? (
          <Button
            variant="link"
            size="xs"
            className="mt-2 px-0 text-muted-foreground"
            onClick={() => {
              setManualModelId(false);
              setModelId(probeModels[0] ?? "");
            }}
          >
            <Trans>Use a found model</Trans>
          </Button>
        ) : null}
      </div>
      {isUnlistedCompatibleModel(modelId, probeModels) ? (
        <p className="mt-2 text-muted-foreground" role="status">
          <Trans>The server didn’t list this model.</Trans>
        </p>
      ) : null}
      {probeError ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-destructive" role="status">
            {probeError}
          </p>
          <Button type="button" variant="outline" size="xs" onClick={discoverModels}>
            <Trans>Try again</Trans>
          </Button>
        </div>
      ) : null}
      {endpointPreset ? null : (
        <Disclosure className="mt-4 text-body text-muted-foreground" summary={t`Advanced`}>
          <ModelHeadersEditor
            rows={headerRows}
            onChange={(rows) => {
              setHeaderRows(rows);
              resetOpenAiCompatibleProbe();
            }}
          />
        </Disclosure>
      )}
    </div>
  );
}

/** Signing in with a subscription: the start button, then the code or link to finish. */
function SubscriptionSignIn({ model }: { model: OnboardingModel }) {
  const {
    beginSelectedSubscriptionSignIn,
    cancelOAuthAttempt,
    codeCopied,
    copyOAuthCode,
    reportSignInStep,
    oauth,
    oauthPending,
    pasteCode,
    selected,
    setPasteCode,
    signInLabel,
    submitOAuthCode,
  } = model;

  return (
    <div>
      <SubscriptionSignInSteps
        oauth={oauth}
        setup={selected?.signInSetup}
        startLabel={signInLabel}
        starting={oauthPending}
        onStart={() => beginSelectedSubscriptionSignIn()}
        onRestart={() => {
          cancelOAuthAttempt("replaced");
          beginSelectedSubscriptionSignIn();
        }}
        codeCopied={codeCopied}
        onCopyCode={copyOAuthCode}
        pasteCode={pasteCode}
        onPasteCodeChange={setPasteCode}
        onSubmitCode={() => void submitOAuthCode()}
        onPageOpened={() => reportSignInStep("page_opened")}
      />
    </div>
  );
}
