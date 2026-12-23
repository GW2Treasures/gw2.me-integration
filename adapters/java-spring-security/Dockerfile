FROM maven:3.10.3-eclipse-temurin-25-alpine@sha256:2269dc30d42b130864c97d03a09db6afb2126440eda1338b51b064cf2a717909 AS build
WORKDIR /app
COPY settings.xml /root/.m2/settings.xml
COPY pom.xml ./
RUN mvn --batch-mode --no-transfer-progress dependency:go-offline
COPY src ./src
RUN mvn --batch-mode --no-transfer-progress package

FROM eclipse-temurin:25-jre-alpine
COPY --from=build /app/target/adapter.jar /adapter.jar
CMD ["java", "-Xmx192m", "-XX:TieredStopAtLevel=1", "-jar", "/adapter.jar"]
