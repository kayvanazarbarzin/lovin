# Flowable 7.2 REST engine (ADR-002, Apache-2.0) plus Lavin's outbox listener. The listener compiles
# against the engine's own jars, so versions always match; no Maven download.
FROM flowable/flowable-rest:7.2.0@sha256:bcb895b12a95c7a11c07daef9a66c7c7e021038963b0877ee1f01d43059694ee AS engine

FROM azul/zulu-openjdk-alpine:21.0.13.0.3-jdk@sha256:edd34b20e158463f837151f378c41fd659c784da757c9c8b3310a4d48a1d0b26 AS build
COPY --from=engine /app/WEB-INF/lib /deps
COPY src /src
RUN mkdir /out \
 && javac --release 21 -cp "/deps/*" -d /out $(find /src/main/java -name '*.java') \
 && cp -r /src/main/resources/. /out/ \
 && jar --create --file /lavin-flowable-outbox.jar -C /out .

FROM engine
COPY --from=build /lavin-flowable-outbox.jar /app/WEB-INF/lib/lavin-flowable-outbox.jar
